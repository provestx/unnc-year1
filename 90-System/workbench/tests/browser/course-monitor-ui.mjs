// Actual Workbench React tree and clients, synthetic loopback HTTP responses.
// This verifies UI wiring; configured Worker/R2/model acceptance is separate.
import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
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
  loader: {
    ".css": "css",
    ".svg": "dataurl",
    ".woff": "file",
    ".woff2": "file",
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

const dashboardIdle = (key, extra = {}) => ({
  key,
  nextDate: null,
  overdue: false,
  attemptCount: 0,
  questionCount: extra.questionCount ?? 0,
  correct: 0,
  wrong: 0,
  unknown: 0,
  accuracy: null,
  lastAnsweredAt: null,
  status: extra.status ?? "idle",
  sessionId: extra.sessionId ?? null,
  ...extra,
});
function dashboardFromMonitor(monitor) {
  const materials = (monitor.materials ?? []).map((row) => {
    const evidence = row.evidence ?? [];
    const points = row.points ?? [];
    const covered = new Set(evidence.map((item) => item.questionId)).size;
    const bank = points.length;
    return {
      materialVersionId: row.materialVersionId,
      title: row.title,
      courseId: row.courseId,
      sourceReady: row.available === false ? "page_text" : "questions",
      cells: [
        dashboardIdle("understand"),
        dashboardIdle("check", {
          attemptCount: covered,
          questionCount: bank || null,
          status: bank > 0 && covered >= bank ? "done" : "idle",
        }),
        dashboardIdle("followup"),
        dashboardIdle("review", {
          nextDate: points.some((point) => point.state === "review")
            ? "2026-10-11"
            : null,
          overdue: points.some((point) => point.state === "review"),
          status: points.some((point) => point.state === "review")
            ? "overdue"
            : "idle",
          sessionId: evidence[0]?.sessionId ?? null,
        }),
        dashboardIdle("recall", {
          attemptCount: evidence.length,
          status: evidence.length ? "done" : "idle",
          sessionId: evidence[0]?.sessionId ?? null,
        }),
        dashboardIdle("questions", {
          questionCount: bank || null,
          status: row.available === false ? "idle" : "done",
        }),
      ],
    };
  });
  return {
    overview: {
      overdueTaskCount: materials.reduce(
        (count, row) =>
          count + row.cells.filter((cell) => cell.status === "overdue").length,
        0,
      ),
      overallAccuracy: materials.length ? 50 : null,
      notStartedMaterialCount: materials.filter((row) =>
        row.cells.every(
          (cell) => cell.key === "questions" || cell.attemptCount === 0,
        ),
      ).length,
      materialCount: materials.length,
      dueTodayCount: 0,
    },
    materials,
    factsLimited: Boolean(monitor.historyLimited),
    materialsLimited: Boolean(monitor.materialsLimited),
    updatedAt: monitor.updatedAt ?? date,
    today: "2026-10-16",
  };
}

async function open(t, role, display = {}) {
  const context = await browser.newContext(),
    page = await context.newPage();
  page.setDefaultTimeout(20000);
  if (display.guideStatus)
    await context.addInitScript(
      ({ account, status }) => {
        localStorage.setItem(
          `unnc:first-practice-guide:v2:${account}`,
          JSON.stringify({ status }),
        );
      },
      { account, status: display.guideStatus },
    );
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
    username: "provest",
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
    account: { id: account, username: "provest" },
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
      search: url.search,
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
        account: { id: account, username: "provest", role: "user" },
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
    if (url.pathname === "/api/local/data") {
      display.workspaceReadCount = (display.workspaceReadCount ?? 0) + 1;
      if (display.deferRefresh && display.workspaceReadCount === 2) {
        await new Promise((resolve) => {
          display.releaseRefresh = resolve;
        });
      }
    }
    if (
      url.pathname === "/api/local/data" &&
      display.deferWorkspace &&
      (!display.workspaceDeferred || display.deferEveryWorkspace)
    ) {
      display.workspaceDeferred = true;
      await new Promise((resolve) => {
        const timer = display.workspaceAutoReleaseMs
          ? setTimeout(resolve, display.workspaceAutoReleaseMs)
          : null;
        const release = () => {
          if (timer) clearTimeout(timer);
          resolve();
        };
        display.releaseWorkspace = release;
        (display.workspaceReleases ??= []).push(release);
      });
      display.workspaceReleased = true;
    }
    if (
      [
        "/api/local/v2/intake/synthetic-write",
        "/api/local/v2/intake/large-part",
      ].includes(url.pathname)
    )
      return json({ ok: true });
    if (url.pathname === "/api/local/data" && display.workspaceFailures > 0) {
      display.workspaceFailures--;
      return route.fulfill({ status: 503, json: { error: "合成读取故障" } });
    }
    if (url.pathname === "/api/local/tasks/data" && display.tasksUnavailable)
      return route.fulfill({
        status: 503,
        json: { error: "合成任务读取故障" },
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
      return json({
        contractVersion: version,
        complete: display.guideStatus === "done",
      });
    if (url.pathname === "/api/local/v2/learning/review-preferences")
      return json({
        contractVersion: version,
        preferences: { revision: null, maxItems: 10, maxMinutes: 25 },
      });
    if (url.pathname === "/api/local/v2/learning/calendar")
      return json({
        contractVersion: version,
        calendar: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          coverage: "complete",
          activity: {},
        },
      });
    if (url.pathname === "/api/local/v2/learning/calendar-provenance")
      return json({
        contractVersion: version,
        provenance: {
          ownerId: account,
          materials: [],
          activeSessionIds: [],
          taskSources: [],
        },
      });
    if (url.pathname === "/api/local/v2/learning/task-deadlines")
      return json({
        contractVersion: version,
        taskDeadlines: { coverage: "complete", basis: {}, due: {} },
      });
    if (
      url.pathname === "/api/local/v2/course-preferences" &&
      display.courseStatus
    )
      return route.fulfill({
        status: display.courseStatus,
        json: { error: { code: "FORBIDDEN" } },
      });
    if (url.pathname === "/api/local/v2/course-preferences")
      return json({
        contractVersion: version,
        preferences: [],
        courses: catalog,
      });
    if (url.pathname === "/api/local/v2/learning/review-plan")
      return json({ reviewPlan: { coverage: "partial", reviews: [] } });
    if (url.pathname === "/api/local/v2/learning/review-results")
      return json({ results: [] });
    if (url.pathname === "/api/local/v2/materials/initial-questions")
      return json(null);
    if (url.pathname === "/api/local/v2/learning/monitor") {
      if (display.monitorDelay)
        await new Promise((resolve) =>
          setTimeout(resolve, display.monitorDelay),
        );
      if (display.monitorFail)
        return route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } });
      const result = structuredClone(
        display.monitor ?? {
          materials: [],
          historyLimited: false,
          materialsLimited: false,
          updatedAt: date,
        },
      );
      if (url.searchParams.has("courseId"))
        result.materials = result.materials.filter(
          (material) => material.courseId === url.searchParams.get("courseId"),
        );
      return json({
        contractVersion: version,
        monitor: result,
      });
    }
    if (url.pathname === "/api/local/v2/learning/dashboard") {
      if (display.monitorDelay)
        await new Promise((resolve) =>
          setTimeout(resolve, display.monitorDelay),
        );
      if (display.monitorFail)
        return route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } });
      const result = structuredClone(
        display.dashboard ??
          dashboardFromMonitor(
            display.monitor ?? {
              materials: [],
              historyLimited: false,
              materialsLimited: false,
              updatedAt: date,
            },
          ),
      );
      if (url.searchParams.has("courseId"))
        result.materials = result.materials.filter(
          (material) => material.courseId === url.searchParams.get("courseId"),
        );
      return json({
        contractVersion: version,
        dashboard: result,
      });
    }
    if (url.pathname === "/api/local/v2/courses") {
      if (
        request.method() === "GET" &&
        display.deferCourses &&
        !display.coursesDeferred
      ) {
        display.coursesDeferred = true;
        await new Promise((resolve) => {
          display.releaseCourses = resolve;
        });
      }
      if (request.method() === "GET" && display.courseStatus)
        return route.fulfill({
          status: display.courseStatus,
          json: { error: "UNAVAILABLE" },
        });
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
    if (url.pathname === "/api/local/v2/materials/preview")
      return json({ contractVersion: version, preview: null });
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
    if (url.pathname === "/api/local/v2/learning/session" && display.session)
      return json({ contractVersion: version, session: display.session });
    if (
      url.pathname === "/api/local/v2/learning/history" &&
      display.deferHistory
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (url.pathname === "/api/local/v2/learning/history")
      return json({ contractVersion: version, history: [] });
    if (url.pathname === "/api/local/v2/learning/followups")
      return json({ contractVersion: version, candidates: [] });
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
  await page.goto(origin + (display.initialPath ?? "/courses"));
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  if (display.initialPath === "/" && !display.expectNoWorkspace)
    await page.locator("h1[data-today-greeting]").waitFor();
  else if (display.initialPath !== "/" && !display.expectNoWorkspace)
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
      guideStatus: "done",
    });
    await page.setViewportSize({ width, height: 900 });
    // Sidebar components use an accessible list rather than a nav element.
    async function go(label) {
      if (width >= 769 && label === "掌握情况") {
        await page
          .getByRole("button", { name: "掌握情况", exact: true })
          .first()
          .click();
        return;
      }
      const desktopTab = page
        .locator(".studio-nav-links")
        .getByRole("button", { name: label, exact: true });
      if (await desktopTab.isVisible()) {
        await desktopTab.click();
        return;
      }
      const sidebar = page.locator(
        width < 768
          ? '[data-sidebar="sidebar"][data-mobile="true"]'
          : '[data-slot="sidebar"][data-side="left"]',
      );
      // A submenu can still be mounting inside an already expanded sidebar.
      const needsOpen =
        width < 768
          ? !(await sidebar.count()) ||
            (await sidebar.getAttribute("data-state")) !== "open"
          : (await sidebar.getAttribute("data-state")) === "collapsed";
      if (needsOpen)
        await page.locator('[data-slot="sidebar-trigger"]').first().click();
      await sidebar
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true })
        .click();
      if (width < 768)
        await page
          .locator('[data-sidebar="sidebar"][data-mobile="true"]')
          .waitFor({ state: "detached" });
    }
    await go("今天");
    await page.locator("h1[data-today-greeting]").waitFor();
    const nav = page.locator(".studio-nav-links .studio-nav-tab");
    const layout = await nav.evaluateAll((tabs) =>
      tabs.map((tab) => {
        const box = tab.getBoundingClientRect();
        return {
          top: Math.round(box.top),
          width: box.width,
          right: box.right,
          fits: tab.scrollWidth <= tab.clientWidth + 1,
        };
      }),
    );
    assert.equal(layout.length, 7);
    assert.equal(
      new Set(layout.map((tab) => tab.top)).size,
      1,
      "navigation uses one row",
    );
    assert.ok(
      layout.every(
        (tab) => tab.fits && tab.width >= 44 && tab.right <= width + 1,
      ),
      JSON.stringify(layout),
    );
    await go("备考 · 讲义与模拟卷");
    await page.waitForURL(/\/exams/);
    await go("今天");
    await page.locator("h1[data-today-greeting]").waitFor();
    if (width >= 768)
      assert.equal(
        await page
          .locator(
            '.studio-nav-links [aria-current="page"]:visible, [aria-label="主要导航"] [aria-current="page"]:visible',
          )
          .innerText(),
        "今天",
      );
    const upload = page.getByRole("button", { name: "上传资料" });
    const box = await upload.boundingBox();
    assert.ok(box.y + box.height < 900, "upload must be in first viewport");
    await page.screenshot({
      path: `/tmp/course-home-${width}.png`,
      fullPage: true,
    });
    await upload.click();
    const chooser = page.getByRole("dialog", { name: "上传资料" });
    await chooser.waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.equal(
      await chooser
        .getByRole("button", { name: "上传资料", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    const materialDialog = page.getByRole("dialog", {
      name: "上传资料",
      exact: true,
    });
    await materialDialog.waitFor();
    const rect = await materialDialog.boundingBox();
    assert.ok(
      rect.width > 0 && rect.height > 0,
      "single upload dialog is visible",
    );
    await materialDialog.getByRole("button", { name: "关闭上传卡片" }).click();
    await upload.click();
    await page
      .getByRole("dialog", { name: "上传资料" })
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
    await go("掌握情况");
    await page
      .getByRole("heading", { name: "掌握情况", exact: true })
      .waitFor();
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    if (width < 769) {
      const sub = page.locator('[aria-label="主要导航"] .practice-sub-menu');
      assert.deepEqual(await sub.getByRole("link").allTextContents(), [
        "处理队列",
        "掌握情况",
        "错题追问",
      ]);
      const selectedNavigation = page.locator(
        '[aria-label="主要导航"] [aria-current="page"]',
      );
      assert.equal(await selectedNavigation.count(), 1);
      assert.equal(await selectedNavigation.innerText(), "掌握情况");
    } else {
      assert.equal(
        await page.locator(".studio-nav-links [aria-current=page]").innerText(),
        "课程",
      );
    }
    await go("日常回忆与错题");
    await page
      .locator('[data-first-practice="choose-course-material"]')
      .waitFor();
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    if (width < 769)
      assert.deepEqual(
        await page
          .locator('[aria-label="主要导航"] .practice-sub-menu')
          .getByRole("link")
          .allTextContents(),
        ["处理队列", "掌握情况", "错题追问"],
      );
    await go("任务中心");
    await page
      .getByRole("heading", { name: "任务中心", exact: true, level: 1 })
      .waitFor();
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    if (width < 769)
      assert.equal(
        await page
          .locator('[aria-label="主要导航"] [aria-current="page"]')
          .innerText(),
        "任务中心",
      );
    await page
      .getByRole(width < 769 ? "link" : "button", { name: "状态与设置" })
      .waitFor();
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

for (const width of [320, 390, 1280])
  test(`monitor empty state keeps navigation without repeated account or scope copy at ${width}px`, async (t) => {
    const { page, requests } = await open(t, "user", {
      monitor: {
        materials: [],
        historyLimited: false,
        materialsLimited: false,
        updatedAt: date,
      },
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + "/courses/monitor");
    await page
      .getByRole("heading", { name: "还没有可汇总的课件", exact: true })
      .waitFor();
    assert.ok(
      requests.some(
        (request) => request.path === "/api/local/v2/learning/dashboard",
      ),
    );
    assert.equal(
      await page.getByText("正在更新练习情况…", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("link", { name: "网站管理", exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("link", { name: "密码重置", exact: true }).count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("link", { name: "指定邮箱邀请", exact: true })
        .count(),
      0,
    );
    assert.equal(await page.locator(".account-learning-banner").count(), 0);
    assert.equal(
      await page.locator(".page-heading .eyebrow").isVisible(),
      false,
    );
    assert.equal(await page.locator(".page-footer").isVisible(), false);
    const panel = page.getByRole("region", { name: "掌握情况", exact: true });
    assert.doesNotMatch(
      await panel.innerText(),
      /仅描述已保存|未保存可核验|暂无可靠知识点|最近最多 100|读取于|无记录不代表/,
    );
    assert.ok(
      await panel
        .getByRole("button", { name: "刷新", exact: true })
        .isVisible(),
    );
    assert.ok(
      await panel
        .getByRole("button", { name: "查看全部练习记录与报告", exact: true })
        .isVisible(),
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.screenshot({
      path: `/tmp/mastery-empty-${width}.png`,
      fullPage: true,
    });
    await panel
      .getByRole("button", { name: "查看课程资料", exact: true })
      .click();
    await page.waitForFunction(() => location.pathname === "/courses");
    assert.equal(
      requests.some((request) => request.method !== "GET"),
      false,
    );
  });

test("home selected upload survives modal close and guards navigation to tasks", async (t) => {
  const { page } = await open(t, "user", { catalog: structuredClone(catalog) });
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料" }).click();
  await page
    .getByRole("dialog", { name: "上传资料" })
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
  assert.equal(prompts, 0);
  assert.equal(new URL(page.url()).pathname, "/tasks");
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料" }).click();
  await page
    .getByRole("dialog", { name: "上传资料" })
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
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料" }).click();
  await page
    .getByRole("dialog", { name: "上传资料" })
    .getByRole("button", { name: /上传资料/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog.waitFor();
  await dialog.locator('input[type="file"]').setInputFiles({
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
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "掌握情况", exact: true })
    .click();
  await page.getByRole("heading", { name: "掌握情况", exact: true }).waitFor();
  let prompts = 0;
  page.once("dialog", async (confirmation) => {
    prompts++;
    await confirmation.dismiss();
  });
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "任务中心", exact: true })
    .click();
  assert.equal(prompts, 0);
  assert.equal(new URL(page.url()).pathname, "/tasks");
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料" }).click();
  await page
    .getByRole("dialog", { name: "上传资料" })
    .getByRole("button", { name: /上传资料/ })
    .click();
  await dialog.waitFor();
  assert.equal(
    await dialog
      .locator('input[type="file"]')
      .evaluate((input) => input.files[0]?.name),
    "monitor-draft.docx",
  );
});

const evidenceSession = "55555555-5555-4555-8555-555555555555";
const evidenceAnswer = "66666666-6666-4666-8666-666666666666";
const evidenceSources = [
  { page: 3, excerptHash: "a".repeat(64), unit: "page" },
];
const evidenceQuestion = {
  questionId: "Q1",
  prompt: "解释复合函数求导时为何需要内层导数。",
  sources: evidenceSources,
};
const evidenceGrade = {
  answerId: evidenceAnswer,
  questionId: "Q1",
  verdict: "partial",
  errorKind: "minor",
  feedback: "外层步骤正确，缺少内层导数。",
  nextPrompt: "哪一步还需要求导？",
  sources: evidenceSources,
  report: {
    missingPoints: ["内层导数及其乘法步骤"],
    allPoints: ["外层导数", "内层导数及其乘法步骤"],
  },
};
const evidenceRow = {
  sessionId: evidenceSession,
  answerId: evidenceAnswer,
  questionId: "Q1",
  savedAt: date,
  state: "graded",
  verdict: "partial",
  feedback: evidenceGrade.feedback,
  missingPoints: evidenceGrade.report.missingPoints,
  omissionsLimited: false,
};
const monitorFixture = () => ({
  materials: [
    {
      materialVersionId: intake,
      title: "复合函数求导 · Week 3.pdf",
      courseId,
      available: true,
      sourceExcluded: false,
      evidenceLimited: false,
      evidence: [
        evidenceRow,
        ...["awaiting_grade", "grading", "failed", "unknown", "cancelled"].map(
          (state, i) => ({
            ...evidenceRow,
            answerId: `77777777-7777-4777-8777-77777777777${i}`,
            state,
            questionId: `Q${i + 2}`,
            verdict: null,
            feedback: null,
            missingPoints: null,
          }),
        ),
      ],
      points: [
        {
          ...evidenceQuestion,
          prompt: evidenceQuestion.prompt,
          sources: [{ page: 3, unit: "page" }],
          state: "review",
          pending: false,
          sessionId: evidenceSession,
          answerId: evidenceAnswer,
          reviewAnswerIds: [],
          lastAt: date,
          feedback: evidenceGrade.feedback,
        },
        ...["awaiting_grade", "grading", "failed", "unknown", "cancelled"].map(
          (state, i) => ({
            ...evidenceQuestion,
            questionId: `Q${i + 2}`,
            prompt: `Synthetic pending question ${i + 2}`,
            sources: [{ page: 3, unit: "page" }],
            state: "pending",
            pending: true,
            sessionId: evidenceSession,
            answerId: `77777777-7777-4777-8777-77777777777${i}`,
            reviewAnswerIds: [],
            lastAt: date,
            feedback: null,
          }),
        ),
      ],
    },
  ],
  historyLimited: false,
  materialsLimited: false,
  updatedAt: date,
});
const reportFixture = () => ({
  ownerId: account,
  sessionId: evidenceSession,
  revision: "88888888-8888-4888-8888-888888888888",
  source: {
    selection: {
      materialVersionId: intake,
      setId: "99999999-9999-4999-8999-999999999999",
      setRevision: "synthetic-v1",
      questionIds: ["Q1"],
    },
    questions: [evidenceQuestion],
    fingerprint: "b".repeat(64),
  },
  answers: [
    {
      answerId: evidenceAnswer,
      questionId: "Q1",
      text: "原始回答：我只写出了外层导数。",
      savedAt: date,
      grade: evidenceGrade,
    },
    {
      answerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      questionId: "Q1",
      text: "后来的回答",
      savedAt: date,
      grade: {
        ...evidenceGrade,
        answerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        verdict: "correct",
        errorKind: "none",
        report: {
          missingPoints: [],
          allPoints: ["外层导数", "内层导数及其乘法步骤"],
        },
      },
    },
  ],
  job: null,
  state: "active",
  mode: "recall",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
});
for (const width of [320, 390, 1280])
  test(`mastery evidence and exact original answer at ${width}px`, async (t) => {
    const display = {
      catalog: structuredClone(catalog),
      monitor: monitorFixture(),
      session: reportFixture(),
      guideStatus: "done",
    };
    const { page, requests } = await open(t, "user", display);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + "/courses/monitor?mid=" + intake);
    const panel = page.getByRole("region", { name: "掌握情况", exact: true });
    await panel
      .getByText("复合函数求导 · Week 3.pdf", { exact: true })
      .waitFor();
    await panel.getByRole("button", { name: /检测/ }).first().waitFor();
    await panel
      .getByRole("button", { name: /回忆练习/ })
      .first()
      .waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    await page.screenshot({
      path: `/tmp/mastery-evidence-${width}.png`,
      fullPage: true,
    });
    await panel
      .getByRole("button", { name: /回忆练习/ })
      .first()
      .click();
    await page.waitForFunction(() =>
      location.pathname.startsWith("/practice/"),
    );
    assert.equal(
      requests.some((r) => r.method !== "GET"),
      false,
      "dashboard navigation never writes or dispatches AI: " +
        JSON.stringify(
          requests
            .filter((r) => r.method !== "GET")
            .map((r) => [r.method, r.path]),
        ),
    );
  });
test("mastery separates loading, read failure, no evidence and unavailable source", async (t) => {
  const display = {
    catalog: structuredClone(catalog),
    monitor: monitorFixture(),
    monitorDelay: 350,
    monitorFail: true,
  };
  const { page } = await open(t, "user", display);
  await page.goto(origin + `/courses/monitor?course=${courseId}&mid=${intake}`);
  await page.getByText("正在读取练习情况…", { exact: true }).waitFor();
  await page
    .getByRole("alert")
    .filter({ hasText: "掌握情况读取失败" })
    .waitFor();
  display.monitorFail = false;
  display.monitor.materials[0].evidence = [];
  display.monitor.materials[0].points = display.monitor.materials[0].points.map(
    (point) => ({
      ...point,
      state: "untested",
      pending: false,
      sessionId: null,
      answerId: null,
      feedback: null,
    }),
  );
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  await page.getByText("未开始", { exact: true }).first().waitFor();
  display.monitor.historyLimited = true;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page
    .getByText(/已显示近期练习；更早的历史可在“练习记录”中查看/)
    .waitFor();
});

test("mastery omits the separator when a course has no code", async (t) => {
  const noCode = structuredClone(catalog);
  noCode[0].code = "";
  const { page } = await open(t, "user", {
    catalog: noCode,
    monitor: monitorFixture(),
  });
  await page.goto(origin + "/courses/monitor");
  const panel = page.getByRole("region", { name: "掌握情况", exact: true });
  await panel.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  const label = panel.locator(".mastery-table small").first();
  await label.waitFor();
  assert.equal((await label.textContent()).trim(), "微积分");
  assert.doesNotMatch(await label.textContent(), / · /);
});

test("course and sidebar mastery entries preserve explicit scope and clear implicit scope", async (t) => {
  const { page } = await open(t, "user", {
    catalog: structuredClone(catalog),
    monitor: monitorFixture(),
  });
  await page.goto(origin + "/courses?course=" + courseId);
  const mastery = page.getByRole("button", {
    name: "查看本课程掌握情况",
    exact: true,
  });
  const history = page.getByRole("button", {
    name: "全部练习记录",
    exact: true,
  });
  await mastery.waitFor();
  await history.waitFor();
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const first = await mastery.boundingBox();
    const second = await history.boundingBox();
    assert.ok(first && second);
    assert.ok(
      first.x + first.width <= second.x ||
        second.x + second.width <= first.x ||
        first.y + first.height <= second.y ||
        second.y + second.height <= first.y,
      `course actions overlap at ${width}px`,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `course page overflows at ${width}px`,
    );
    if (width >= 1024) {
      assert.ok(
        await page.getByRole("button", { name: "新建课程" }).isVisible(),
      );
      assert.ok(
        await page.getByRole("button", { name: "管理课程" }).isVisible(),
      );
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "管理课程" }).click();
  await page.getByLabel("选择本人课程").waitFor();
  await page.getByRole("button", { name: "关闭课程管理" }).click();
  await page.getByRole("button", { name: "新建课程" }).click();
  await page.getByLabel("课程名称", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭新建课程" }).click();
  await page
    .getByRole("button", { name: "查看本课程掌握情况", exact: true })
    .click();
  await page.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("course"), courseId);
  assert.equal(new URL(page.url()).searchParams.has("mid"), false);
  await page.goto(origin + "/courses/monitor?mid=" + intake);
  await page.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "掌握情况", exact: true })
    .click();
  assert.equal(new URL(page.url()).searchParams.has("mid"), false);
  assert.equal(new URL(page.url()).searchParams.has("course"), false);
});

for (const width of [320, 390, 768, 1024, 1440])
  test(`mastery layout after completed onboarding, long filenames and question filters at ${width}px`, async (t) => {
    const monitor = monitorFixture();
    const first = monitor.materials[0];
    first.title =
      "Synthetic-Week03-复合函数求导与来源核对-" +
      "long-filename-".repeat(5) +
      ".pdf";
    monitor.materials.push({
      ...structuredClone(first),
      materialVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      title: "Synthetic-Week04-暂无作答记录.pdf",
      evidence: [],
      points: first.points.map((point) => ({
        ...point,
        state: "untested",
        pending: false,
        sessionId: null,
        answerId: null,
        feedback: null,
      })),
    });
    const { page, requests } = await open(t, "user", {
      catalog: structuredClone(catalog),
      monitor,
      guideStatus: "done",
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + `/courses/monitor?course=${courseId}`);
    const panel = page.getByRole("region", { name: "掌握情况", exact: true });
    await panel.getByText(first.title, { exact: true }).waitFor();
    const rows = panel.locator(".mastery-table tbody tr");
    assert.equal(await rows.count(), 2);
    assert.equal(
      await rows.first().locator(".mastery-title").innerText(),
      first.title,
    );
    await page.screenshot({
      path: `/tmp/mastery-layout-${width}.png`,
      fullPage: true,
    });
    await page.screenshot({
      path: `/tmp/mastery-layout-viewport-${width}.png`,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    assert.equal(
      await panel
        .locator("button")
        .evaluateAll((buttons) =>
          buttons.every(
            (button) => button.getBoundingClientRect().height >= 44,
          ),
        ),
      true,
      "actions retain a 44px touch target",
    );
    assert.doesNotMatch(
      await panel.innerText(),
      /仅描述已保存|未保存可核验|暂无可靠知识点|最近最多 100|读取于/,
    );
    assert.equal(
      requests.some((request) => request.method !== "GET"),
      false,
      "dashboard layout is read-only",
    );
  });

test("today requests the authenticated task shell before the full workspace", async (t) => {
  const { page, requests } = await open(t, "user", { initialPath: "/" });
  if (!requests.some((request) => request.path === "/api/local/data"))
    await page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/local/data",
    );
  const paths = requests.map((request) => request.path);
  assert.ok(paths.indexOf("/api/local/tasks/data") >= 0);
  assert.ok(
    paths.indexOf("/api/local/data") > paths.indexOf("/api/local/tasks/data"),
  );
});

test("today shares the scoped history read and does not warm it twice", async (t) => {
  const display = { initialPath: "/", deferHistory: true, guideStatus: "done" };
  const { page, requests } = await open(t, "user", display);
  await page.waitForTimeout(4000);
  assert.equal(
    requests.filter(
      (request) => request.path === "/api/local/v2/learning/history",
    ).length,
    1,
  );
});

test("today starts one public maintenance check", async (t) => {
  const { page, requests } = await open(t, "user", {
    initialPath: "/",
    guideStatus: "done",
  });
  await page.waitForTimeout(4000);
  assert.equal(
    requests.filter((request) => request.path === "/api/public/maintenance")
      .length,
    1,
  );
});

test("a saved practice opens while the unrelated full workspace is still reading", async (t) => {
  const display = {
    initialPath: `/practice/recall?psid=${evidenceSession}`,
    expectNoWorkspace: true,
    deferWorkspace: true,
    deferEveryWorkspace: true,
    workspaceAutoReleaseMs: 10000,
    session: reportFixture(),
    guideStatus: "done",
  };
  const { page, requests } = await open(t, "user", display);
  t.after(() => display.workspaceReleases?.forEach((release) => release()));
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
  assert.equal(typeof display.releaseWorkspace, "function");
  assert.notEqual(display.workspaceReleased, true);
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "后来的回答",
  );
  assert.ok(
    requests.some(
      (request) => request.path === "/api/local/v2/learning/session",
    ),
  );
  display.workspaceReleases.forEach((release) => release());
});

test("homepage starts one course read while choosing upload and shows loading instead of an empty catalog", async (t) => {
  const display = {
    initialPath: "/",
    deferCourses: true,
    catalog: structuredClone(catalog),
    guideStatus: "done",
  };
  const { page, requests } = await open(t, "user", display);
  await page.getByRole("button", { name: "上传资料" }).click();
  const chooser = page.getByRole("dialog", { name: "上传资料" });
  await chooser.waitFor();
  await page.waitForTimeout(500);
  assert.equal(
    typeof display.releaseCourses,
    "function",
    "course read should start when the upload dialog opens",
  );
  await chooser.getByRole("button", { name: /上传资料/ }).click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog.getByText("正在读取课程目录…", { exact: true }).waitFor();
  assert.equal(
    await dialog
      .getByText("还没有课程。先在下方创建课程，再上传资料。")
      .count(),
    0,
  );
  display.releaseCourses();
  await dialog
    .getByText("正在读取课程目录…", { exact: true })
    .waitFor({ state: "detached" });
  await dialog.getByText("CALC · 微积分", { exact: true }).waitFor();
  assert.equal(
    requests.filter(
      (request) =>
        request.path === "/api/local/v2/courses" && request.method === "GET",
    ).length,
    1,
  );
});

test("course loading failure clears after a confirmed catalog refresh", async (t) => {
  const display = {
    initialPath: "/",
    courseStatus: 503,
    catalog: structuredClone(catalog),
    guideStatus: "done",
  };
  const { page } = await open(t, "user", display);
  await page.getByRole("button", { name: "上传资料" }).click();
  await page
    .getByRole("dialog", { name: "上传资料" })
    .getByRole("button", { name: /上传资料/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  const error = dialog
    .getByRole("alert")
    .filter({ hasText: "课程目录读取未完成" });
  await error.waitFor();
  display.courseStatus = 0;
  await page.evaluate(() =>
    fetch("/api/local/v2/courses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "新课程",
        code: "NEW",
        academicYear: "2026-2027",
        term: "semester_1",
      }),
    }),
  );
  await error.waitFor({ state: "detached" });
  await dialog
    .locator("option")
    .filter({ hasText: "CALC · 微积分" })
    .waitFor({ state: "attached" });
});

test("upload parts do not restart unrelated course and workspace reads", async (t) => {
  const display = {
    initialPath: "/",
    deferWorkspace: true,
    deferCourses: true,
    catalog: structuredClone(catalog),
  };
  const { page, requests } = await open(t, "user", display);
  await page.getByRole("button", { name: "上传资料" }).click();
  await page.waitForTimeout(2200);
  assert.equal(typeof display.releaseWorkspace, "function");
  assert.equal(typeof display.releaseCourses, "function");
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++)
      await fetch("/api/local/v2/intake/large-part", { method: "POST" });
  });
  display.releaseWorkspace();
  display.releaseCourses();
  await page.waitForTimeout(800);
  assert.equal(
    requests.filter((request) => request.path === "/api/local/data").length,
    1,
  );
  assert.equal(
    requests.filter(
      (request) =>
        request.path === "/api/local/v2/courses" && request.method === "GET",
    ).length,
    1,
  );
});

test("upload invalidating an initial workspace read recovers without repeated reads", async (t) => {
  const display = {
    initialPath: "/",
    deferWorkspace: true,
    catalog: structuredClone(catalog),
  };
  const { page, requests } = await open(t, "user", display);
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="主要导航"]'),
  );
  await page.waitForTimeout(2200);
  assert.equal(typeof display.releaseWorkspace, "function");
  await page.evaluate(() =>
    fetch("/api/local/v2/intake/synthetic-write", { method: "POST" }),
  );
  display.releaseWorkspace();
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程与资料", exact: true })
    .click();
  await page
    .locator("div.course-create-disclosure")
    .waitFor({ state: "attached", timeout: 10000 });
  await page.waitForTimeout(600);
  assert.equal(
    requests.filter((request) => request.path === "/api/local/data").length,
    2,
  );
});

test("refreshing an established workspace keeps navigation and interaction available", async (t) => {
  const display = {
    initialPath: "/",
    deferRefresh: true,
    catalog: structuredClone(catalog),
  };
  const { page, requests } = await open(t, "user", display);
  await page.waitForTimeout(2200);
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程与资料", exact: true })
    .click();
  await page
    .locator("div.course-create-disclosure")
    .waitFor({ state: "attached" });
  await page.getByRole("button", { name: "刷新资料", exact: true }).click();
  await page.waitForTimeout(150);
  assert.equal(typeof display.releaseRefresh, "function");
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.locator("h1[data-today-greeting]").waitFor();
  assert.equal(
    await page.getByText("正在读取课程与资料…", { exact: true }).count(),
    0,
  );
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程与资料", exact: true })
    .click();
  await page
    .locator("div.course-create-disclosure")
    .waitFor({ state: "attached" });
  display.releaseRefresh();
  await page.waitForTimeout(400);
  assert.equal(
    requests.filter((request) => request.path === "/api/local/data").length,
    2,
  );
});

test("failed initial workspace read retries on navigation and provides a manual retry", async (t) => {
  const display = {
    initialPath: "/",
    workspaceFailures: 2,
    catalog: structuredClone(catalog),
  };
  const { page, requests } = await open(t, "user", display);
  const alert = page
    .getByRole("alert")
    .filter({ hasText: "课程与资料读取失败" });
  await alert.waitFor();
  assert.ok(await page.locator("h1[data-today-greeting]").isVisible());
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程与资料", exact: true })
    .click();
  await page.waitForFunction(() => location.pathname === "/courses");
  await alert.waitFor();
  await page.waitForTimeout(2300);
  assert.equal(
    requests.filter((r) => r.path === "/api/local/data").length,
    2,
    "failure must not cause an automatic retry loop",
  );
  await alert
    .getByRole("button", { name: "重试读取课程与资料", exact: true })
    .click();
  await page.locator("div.course-create-disclosure").waitFor();
  await alert.waitFor({ state: "detached" });
  assert.equal(requests.filter((r) => r.path === "/api/local/data").length, 3);
});

test("a failed initial read without a task shell still exposes a working retry", async (t) => {
  const { page, requests } = await open(t, "user", {
    initialPath: "/",
    workspaceFailures: 1,
    tasksUnavailable: true,
    expectNoWorkspace: true,
  });
  const alert = page
    .getByRole("alert")
    .filter({ hasText: "课程与资料读取失败" });
  await alert
    .getByRole("button", { name: "重试读取课程与资料", exact: true })
    .click();
  await page.locator("h1[data-today-greeting]").waitFor();
  await alert.waitFor({ state: "detached" });
  assert.equal(requests.filter((r) => r.path === "/api/local/data").length, 2);
});

test("opening a course monitor requests only that course", async (t) => {
  const monitor = monitorFixture();
  const { page, requests } = await open(t, "user", {
    catalog: structuredClone(catalog),
    monitor,
  });
  const scopedRead = page.waitForResponse((response) =>
    response.url().includes(`/learning/dashboard?courseId=${courseId}`),
  );
  await page.goto(origin + `/courses/monitor?course=${courseId}`);
  await scopedRead;
  const panel = page.getByRole("region", { name: "掌握情况", exact: true });
  await panel.getByText(monitor.materials[0].title, { exact: true }).waitFor();
  assert.ok(
    requests.some(
      (r) =>
        r.path === "/api/local/v2/learning/dashboard" &&
        r.search.includes(courseId),
    ),
  );
});

test("course filtering changes counts, cards and direct actions without mixing other courses", async (t) => {
  const secondCourse = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const secondMaterial = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const monitor = monitorFixture();
  monitor.materials.push({
    ...structuredClone(monitor.materials[0]),
    materialVersionId: secondMaterial,
    courseId: secondCourse,
    title: "Synthetic separate course",
    evidence: [],
    points: monitor.materials[0].points.map((point) => ({
      ...point,
      state: "untested",
      pending: false,
      sessionId: null,
      answerId: null,
      feedback: null,
    })),
  });
  const { page, requests } = await open(t, "user", {
    catalog: [
      ...structuredClone(catalog),
      {
        ...catalog[0],
        courseId: secondCourse,
        code: "OTHER",
        name: "Other course",
      },
    ],
    monitor,
  });
  await page.goto(origin + "/courses/monitor");
  const panel = page.getByRole("region", { name: "掌握情况", exact: true });
  await panel.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  await panel.getByText("Synthetic separate course", { exact: true }).waitFor();
  const scopedRead = page.waitForResponse((response) =>
    response.url().includes(`/learning/dashboard?courseId=${secondCourse}`),
  );
  await page.goto(origin + `/courses/monitor?course=${secondCourse}`);
  await scopedRead;
  await panel.getByText("Synthetic separate course", { exact: true }).waitFor();
  assert.ok(
    requests.some(
      (r) =>
        r.path === "/api/local/v2/learning/dashboard" &&
        r.search.includes(secondCourse),
    ),
  );
  assert.equal(await panel.locator(".mastery-table tbody tr").count(), 1);
  assert.equal(
    await panel.locator(".mastery-title").innerText(),
    "Synthetic separate course",
  );
  await panel
    .getByRole("button", { name: "Synthetic separate course", exact: true })
    .click();
  await page.waitForURL(
    (url) => url.searchParams.get("mid") === secondMaterial,
  );
  assert.equal(new URL(page.url()).searchParams.get("course"), secondCourse);
  assert.equal(
    requests.some((request) => request.method !== "GET"),
    false,
  );
});

test("explicit dont_know is actionable but is not a written or graded answer", async (t) => {
  const monitor = monitorFixture();
  const material = monitor.materials[0];
  material.points = [material.points[0]];
  material.evidence = [
    {
      ...evidenceRow,
      kind: "dont_know",
      state: "awaiting_grade",
      verdict: null,
      missingPoints: null,
      feedback: null,
    },
  ];
  const { page, requests } = await open(t, "user", {
    catalog: structuredClone(catalog),
    monitor,
  });
  await page.goto(origin + `/courses/monitor?course=${courseId}&mid=${intake}`);
  const panel = page.getByRole("region", { name: "掌握情况", exact: true });
  await panel.getByText("复合函数求导 · Week 3.pdf", { exact: true }).waitFor();
  await panel
    .getByRole("button", { name: /回忆练习/ })
    .first()
    .waitFor();
  assert.equal(
    requests.some((request) => request.method !== "GET"),
    false,
  );
});

for (const width of [375, 390, 1280])
  test(`mastery reentry retains results and relevant writes refresh them at ${width}px`, async (t) => {
    const display = {
      catalog: structuredClone(catalog),
      monitor: monitorFixture(),
      monitorDelay: 400,
    };
    const { page, requests } = await open(t, "user", display);
    await page.setViewportSize({ width, height: 900 });
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    const sidebar = page.locator(
      width < 768
        ? '[data-sidebar="sidebar"][data-mobile="true"]'
        : '[data-slot="sidebar"][data-side="left"]',
    );
    await sidebar.getByRole("link", { name: "掌握情况", exact: true }).click();
    const panel = page.getByRole("region", { name: "掌握情况", exact: true });
    await panel
      .getByText("复合函数求导 · Week 3.pdf", { exact: true })
      .waitFor();
    const readCount = (path) =>
      requests.filter((r) => r.path === path && r.method === "GET").length;
    const dashboardPath = "/api/local/v2/learning/dashboard",
      coursePath = "/api/local/v2/courses";
    const dashboardBefore = readCount(dashboardPath),
      coursesBefore = readCount(coursePath);
    const start = Date.now();
    await page.goBack();
    await page.locator("div.course-create-disclosure").waitFor();
    await page.goForward();
    await panel
      .getByText("复合函数求导 · Week 3.pdf", { exact: true })
      .waitFor();
    assert.equal(
      await panel.getByText("正在读取练习情况…", { exact: true }).count(),
      0,
    );
    assert.equal(readCount(dashboardPath), dashboardBefore);
    assert.equal(readCount(coursePath), coursesBefore);
    console.log(
      "MASTERY_WARM",
      JSON.stringify({
        waitMs: Date.now() - start,
        extraDashboard: readCount(dashboardPath) - dashboardBefore,
        extraCourses: readCount(coursePath) - coursesBefore,
      }),
    );
    display.monitor.materials[0].title = "更新后的资料名称";
    await page.evaluate(async () => {
      const response = await fetch("/api/local/v2/courses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "合成课程",
          code: "SYN",
          academicYear: "2026-2027",
          term: "semester_1",
        }),
      });
      if (!response.ok) throw Error("synthetic write failed");
    });
    await panel
      .getByText("更新后的资料名称", { exact: true })
      .first()
      .waitFor();
    assert.equal(readCount(dashboardPath), dashboardBefore + 1);
    assert.equal(
      readCount(coursePath),
      coursesBefore + 1,
      "the course workspace and dashboard share the refresh",
    );
    display.monitorFail = true;
    await panel.getByRole("button", { name: "刷新", exact: true }).click();
    await panel
      .getByRole("alert")
      .filter({ hasText: "掌握情况读取失败" })
      .waitFor();
    assert.equal(
      await panel
        .getByText("更新后的资料名称", { exact: true })
        .first()
        .isVisible(),
      true,
    );
    display.monitorFail = false;
    await panel.getByRole("button", { name: "刷新", exact: true }).click();
    await panel
      .getByRole("alert")
      .filter({ hasText: "掌握情况读取失败" })
      .waitFor({ state: "detached" });
  });

test("course permission failure during write refresh removes old options and allows retry", async (t) => {
  const display = {
    catalog: structuredClone(catalog),
    monitor: monitorFixture(),
  };
  const { page } = await open(t, "user", display);
  await page.getByRole("link", { name: "掌握情况", exact: true }).click();
  const panel = page.getByRole("region", { name: "掌握情况", exact: true });
  const course = panel
    .locator(".mastery-table")
    .getByText("CALC · 微积分", { exact: true });
  await course.waitFor();
  display.courseStatus = 403;
  await page.evaluate(async () => {
    const response = await fetch("/api/local/v2/courses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Synthetic",
        academicYear: "2026-2027",
        term: "semester_1",
      }),
    });
    if (!response.ok) throw Error("Synthetic write failed");
  });
  await panel
    .getByRole("alert")
    .filter({ hasText: "掌握情况读取失败" })
    .waitFor();
  assert.ok(
    await panel
      .getByText("复合函数求导 · Week 3.pdf", { exact: true })
      .isVisible(),
  );
  display.courseStatus = 0;
  await panel.getByRole("button", { name: "刷新", exact: true }).click();
  await course.waitFor();
  assert.equal(
    await panel
      .getByRole("alert")
      .filter({ hasText: "掌握情况读取失败" })
      .count(),
    0,
  );
});

test("first practice uses three stages and can pause and resume on a phone", async (t) => {
  const { page } = await open(t, "user", {
    initialPath: "/",
    guideStatus: "active",
  });
  await page.setViewportSize({ width: 320, height: 740 });
  const guide = page.locator(".first-practice-guide[data-guide-step]");
  await guide.waitFor({ timeout: 20000 });
  assert.equal(await guide.getAttribute("data-guide-step"), "1");
  const stages = guide.getByRole("list", { name: "新手引导步骤" });
  assert.equal(await stages.getByRole("listitem").count(), 3);
  for (const title of ["选课或建课", "上传资料", "开始第一题"])
    assert.ok((await stages.innerText()).includes(title));
  assert.equal(await stages.locator("[aria-current=step]").count(), 1);
  assert.equal(
    await guide.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  await guide.getByRole("button", { name: "暂停引导" }).click();
  await guide.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "恢复本轮引导" }).click();
  await guide.waitFor();
  assert.equal(await guide.getAttribute("data-guide-step"), "1");
});
