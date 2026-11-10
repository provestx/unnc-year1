// Actual Workbench tree; synthetic loopback metadata; no accounts, model calls,
// writes, or production services. Run only after the candidate's local build.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { navigateWorkbench } from "./navigation-helpers.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const evidence =
  process.env.PAPER_SCREENSHOTS ??
  "/workspace/audit-artifacts/ui-next/screenshots";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-paper-directory-"));
fs.mkdirSync(evidence, { recursive: true });
const cssDirectory =
  process.env.PAPER_CSS_DIR ?? path.join(app, "dist/client/_next/static/css");
assert.ok(
  fs.existsSync(cssDirectory),
  `Build candidate CSS first: ${cssDirectory}`,
);
const cssFiles = fs
  .readdirSync(cssDirectory)
  .filter((file) => file.endsWith(".css"))
  .map((file) => path.join(cssDirectory, file));
assert.ok(cssFiles.length, "candidate build must contain compiled CSS");
const watched = [
  "app/courses-view.tsx",
  "app/stage2-workspace.tsx",
  ...fs
    .readdirSync(path.join(app, "app"), { recursive: true })
    .filter((file) => file.endsWith(".css"))
    .map((file) => path.join("app", file)),
]
  .map((file) => path.join(app, file))
  .filter((file) => fs.existsSync(file));
const newestSource = Math.max(
  ...watched.map((file) => fs.statSync(file).mtimeMs),
);
assert.ok(
  Math.max(...cssFiles.map((file) => fs.statSync(file).mtimeMs)) >=
    newestSource,
  "Compiled CSS predates candidate source; rebuild before screenshots",
);
const compiledCss = cssFiles
  .map((file) => fs.readFileSync(file, "utf8"))
  .join("\n");
const buildEvidence = {
  compiledCss: cssFiles.map((file) => ({
    file,
    sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  })),
  sources: watched.map((file) => ({
    file,
    sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  })),
};
fs.writeFileSync(
  path.join(evidence, "paper-material-directory-build.json"),
  JSON.stringify(buildEvidence, null, 2),
);
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {createRoot} from "react-dom/client";import Workbench from ${JSON.stringify(path.join(app, "app/page.tsx"))};window.__paperLoadToken=crypto.randomUUID();createRoot(document.getElementById("root")).render(<Workbench/>);`,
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
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  if (pathname === "/harness.css") {
    response.setHeader("Content-Type", "text/css");
    return response.end(
      compiledCss +
        "\n" +
        fs.readFileSync(path.join(temp, "harness.css"), "utf8"),
    );
  }
  if (pathname === "/harness.js") {
    response.setHeader("Content-Type", "application/javascript");
    return response.end(fs.readFileSync(path.join(temp, "harness.js")));
  }
  const publicAsset = path.join(app, "public", pathname);
  if (
    publicAsset.startsWith(path.join(app, "public") + path.sep) &&
    fs.existsSync(publicAsset) &&
    fs.statSync(publicAsset).isFile()
  ) {
    response.setHeader(
      "Content-Type",
      pathname.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream",
    );
    return response.end(fs.readFileSync(publicAsset));
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script></html>',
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

const version = "unnc-stage2-v1",
  date = "2026-10-26T09:00:00.000Z";
const account = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222",
  B = "33333333-3333-4333-8333-333333333333";
const original = "44444444-4444-4444-8444-444444444444";
const courseName = "Principles of Economics";
const longCourse =
  "Quantitative Methods for Business and Economics — Advanced Statistical Analysis and Research Workshop";
const courses = [
  {
    courseId: A,
    name: courseName,
    code: "ECON101",
    academicYear: "2026-2027",
    term: "semester_1",
    aliases: [],
  },
  {
    courseId: B,
    name: longCourse,
    code: "QUANT202",
    academicYear: "2026-2027",
    term: "semester_1",
    aliases: [],
  },
];
const longName = "Seminar notes — ".repeat(10) + "最终复习资料.pdf";
const materials = Array.from({ length: 21 }, (_, index) => ({
  materialVersionId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, "0")}`,
  courseId: A,
  filename:
    index === 0
      ? "Original-Econ-Key.pdf"
      : `Lecture-${String(index + 1).padStart(2, "0")}.pdf`,
  ...(index === 0
    ? { displayName: "Market Equilibrium Study Notes" }
    : index === 1
      ? { displayName: longName }
      : {}),
  committedAt: date,
  uploadedAt: date,
  originalId: original,
}));
materials.push({
  materialVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  courseId: B,
  filename: "Other-course-private.pdf",
  committedAt: date,
  uploadedAt: date,
  originalId: original,
});
materials.push({
  materialVersionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  filename: "Unassigned-private.pdf",
  committedAt: date,
  uploadedAt: date,
  originalId: original,
});

async function open(t, scenario = "normal", width = 1440) {
  const context = await browser.newContext({
    viewport: { width, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [],
    external = [],
    unexpected = [],
    requests = [];
  let materialReads = 0,
    release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      external.push(url.origin + url.pathname);
      return route.abort("blockedbyclient");
    }
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/auth/me")
      return route.continue();
    requests.push({ path: url.pathname, method: request.method() });
    const json = (value, headers = {}) =>
      route.fulfill({
        json: value,
        headers: {
          "X-Workbench-Read-Owner": account,
          "X-Workbench-Read-Grant": encodeURIComponent("synthetic-1"),
          ...headers,
        },
      });
    if (request.method() !== "GET") {
      unexpected.push(request.method() + " " + url.pathname);
      return route.fulfill({
        status: 405,
        json: { error: "Synthetic read-only fixture" },
      });
    }
    if (url.pathname === "/auth/me")
      return json({
        account: { id: account, username: "Synthetic", role: "user" },
        accountPreview: true,
        csrfToken: "a".repeat(64),
      });
    if (url.pathname === "/api/public/maintenance")
      return json({
        enabled: false,
        message: "",
        retryAfter: 60,
        estimatedRestoreAt: "稍后",
      });
    if (["/api/local/data", "/api/local/tasks/data"].includes(url.pathname))
      return json({
        today: "2026-10-26",
        end: "2026-11-01",
        week: "未登记",
        readAt: date,
        project: "Synthetic private account",
        storageMode: "cloud",
        userRole: "user",
        account: { id: account, username: "Synthetic" },
        accountPreview: true,
        courses: [],
        tasks: [],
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
    if (url.pathname === "/api/local/v2/me")
      return json(
        {
          contractVersion: version,
          kind: "account",
          accountId: account,
          dataOwner: account,
          username: "Synthetic",
          role: "user",
          grantRevision: "synthetic-1",
          capabilities: [
            "own:uploads:write",
            "own:intake:confirm",
            "own:learning:read",
            "own:learning:write",
            "own:learning:grade",
            "own:tasks:write",
          ],
        },
        { "X-Stage2-Model-Mode": "synthetic" },
      );
    if (url.pathname === "/api/local/v2/courses")
      return json({ contractVersion: version, courses });
    if (url.pathname === "/api/local/v2/materials/mine") {
      materialReads++;
      assert.equal(request.headers()["x-workbench-material-course"], "1");
      if (scenario === "loading" && materialReads === 1) await held;
      if (scenario === "retry" && materialReads === 1)
        return route.fulfill({
          status: 503,
          json: {
            contractVersion: version,
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-read-failure",
            },
          },
        });
      return json({
        contractVersion: version,
        materials: scenario === "empty" ? [] : materials,
      });
    }
    if (url.pathname === "/api/local/v2/materials/trash")
      return json({ contractVersion: version, materials: [] });
    if (url.pathname === "/api/local/v2/materials/lifecycle")
      return json({
        contractVersion: version,
        lifecycle: {
          materialVersionId: url.searchParams.get("materialVersionId"),
          revision: null,
          state: "active",
          receiptIds: [original],
          withdrawnAt: null,
          retentionUntil: null,
          canRestore: false,
          permanentCleanupRequiresConfirmation: true,
          affectedQuestionCount: 0,
        },
      });
    if (url.pathname === "/api/local/v2/materials/name") {
      const item = materials.find(
        (row) =>
          row.materialVersionId === url.searchParams.get("materialVersionId"),
      );
      assert.ok(item, "name read must target a fixture material");
      return json({
        materialVersionId: item.materialVersionId,
        displayName: item.displayName ?? item.filename,
        originalFilename: item.filename,
        revision: null,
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
      [
        "/api/local/v2/intake/pending",
        "/api/local/v2/intake/review",
        "/api/local/v2/intake/queue",
      ].includes(url.pathname)
    )
      return json({ contractVersion: version, items: [], nextCursor: null });
    if (url.pathname === "/api/local/history/capabilities")
      return json({ version: 1, state: "ready", checkedAt: date });
    if (url.pathname === "/api/local/history/meta")
      return json({ courses: [], weeks: [], modes: [], statuses: [] });
    if (url.pathname === "/api/local/history")
      return json({ total: 0, records: [], sessions: [], questions: [] });
    unexpected.push(request.method() + " " + url.pathname);
    return route.fulfill({
      status: 500,
      json: { error: "Unexpected fixture route" },
    });
  });
  t.after(async () => {
    release();
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
    assert.deepEqual(errors, [], "browser runtime errors");
    assert.deepEqual(external, [], "external requests are forbidden");
    assert.deepEqual(
      unexpected,
      [],
      "only known read-only fixture requests are permitted",
    );
  });
  await page.goto(origin + "/courses?course=" + A);
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  try {
    await page
      .locator(".course-card")
      .filter({ hasText: courseName })
      .waitFor();
  } catch (error) {
    await page.screenshot({
      path: path.join(evidence, "paper-fixture-startup-failure.png"),
      fullPage: true,
    });
    console.error(
      JSON.stringify(
        {
          url: page.url(),
          text: await page.locator("body").innerText(),
          requests,
          errors,
          unexpected,
        },
        null,
        2,
      ),
    );
    throw error;
  }
  const library = page.getByRole("region", {
    name: "本人已上传课件",
    exact: true,
  });
  await library.waitFor();
  return {
    page,
    context,
    library,
    release,
    requests,
    reads: () => materialReads,
  };
}
const firstName = "Market Equilibrium Study Notes";
const firstRow = (page) =>
  page.getByRole("button", { name: firstName, exact: true });
const search = (library) => library.locator('input[type="search"]');
const checkedRows = (library) =>
  library.locator(".material-row-check input:checked");
const screenshot = (page, name) =>
  page.screenshot({ path: path.join(evidence, name + ".png"), fullPage: true });
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "viewport must not overflow horizontally",
  );
}

test("paper directory: native Workbench desktop/mobile, long names, keyboard dialog and focus return", async (t) => {
  const f = await open(t);
  const { page, library } = f;
  await firstRow(page).waitFor();
  assert.equal(
    await library.locator(".material-library-list > li").count(),
    10,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Other-course-private.pdf", exact: true })
      .count(),
    0,
  );
  const token = await page.evaluate(() => window.__paperLoadToken);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await noOverflow(page);
    await screenshot(page, `paper-directory-${width}`);
  }
  await firstRow(page).focus();
  // Tab to the next real control, then Shift+Tab makes focus-visible apply.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  assert.ok(
    await firstRow(page).evaluate((node) => node === document.activeElement),
  );
  const focusStyle = await firstRow(page).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      outline: style.outlineStyle,
      width: style.outlineWidth,
      shadow: style.boxShadow,
    };
  });
  assert.ok(
    (focusStyle.outline !== "none" && focusStyle.width !== "0px") ||
      focusStyle.shadow !== "none",
    "keyboard focus has a visible treatment",
  );
  await screenshot(page, "paper-directory-keyboard-focus-320");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: firstName, exact: true });
  await dialog.waitFor();
  await page.waitForFunction(
    () => !document.querySelector("dialog .material-delete-trigger")?.disabled,
  );
  await noOverflow(page);
  await screenshot(page, "paper-directory-actions-320");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(
    (name) => document.activeElement?.getAttribute("aria-label") === name,
    firstName,
  );
  assert.equal(
    await library
      .getByRole("combobox", { name: "资料课程范围", exact: true })
      .inputValue(),
    "current",
    "opening and closing an existing row retains the course filter",
  );
  await library.getByText("21 份已归档资料", { exact: true }).waitFor();
  assert.ok(page.url().includes("course=" + A));
  assert.equal(
    await page.evaluate(() => window.__paperLoadToken),
    token,
    "actions use native navigation without reload",
  );
});

test("paper directory: filename/display-name search, current-page selection and scope resets", async (t) => {
  const f = await open(t);
  const { page, library } = f;
  await firstRow(page).waitFor();
  const find = search(library);
  await find.waitFor();
  await library
    .getByRole("checkbox", { name: "全选当前页", exact: true })
    .check();
  assert.equal(await checkedRows(library).count(), 10);
  await library
    .getByRole("navigation", { name: "资料分页", exact: true })
    .getByRole("button", { name: "下一页", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Lecture-11.pdf", exact: true })
    .waitFor();
  assert.equal(await checkedRows(library).count(), 0);
  await library
    .getByRole("checkbox", { name: "选择Lecture-11.pdf", exact: true })
    .check();
  await find.fill("original-econ-key");
  await firstRow(page).waitFor();
  assert.equal(
    await library.locator(".material-library-list > li").count(),
    1,
    "original filename remains searchable after rename",
  );
  assert.equal(await checkedRows(library).count(), 0);
  await library
    .getByRole("checkbox", { name: "选择" + firstName, exact: true })
    .check();
  await find.fill("MARKET EQUILIBRIUM");
  await firstRow(page).waitFor();
  assert.equal(
    await checkedRows(library).count(),
    0,
    "query changes clear batch selection even when matched row is unchanged",
  );
  await firstRow(page).click();
  const searchedDialog = page.getByRole("dialog", {
    name: firstName,
    exact: true,
  });
  await searchedDialog.waitFor();
  await page.keyboard.press("Escape");
  await searchedDialog.waitFor({ state: "detached" });
  assert.equal(
    await find.inputValue(),
    "MARKET EQUILIBRIUM",
    "dialog return preserves the entered search",
  );
  assert.equal(
    await library
      .getByRole("combobox", { name: "资料课程范围", exact: true })
      .inputValue(),
    "current",
  );
  await library.getByText("找到 1 / 21 份资料", { exact: true }).waitFor();
  assert.ok(page.url().includes("course=" + A));
  await find.fill("no-such-synthetic-material");
  await page.getByText(/没有匹配|未找到|没有找到/).waitFor();
  assert.equal(await library.locator(".material-library-list > li").count(), 0);
  await screenshot(page, "paper-directory-search-empty-1440");
  await find.fill("");
  await firstRow(page).waitFor();
  await library
    .getByRole("checkbox", { name: "选择" + firstName, exact: true })
    .check();
  await library
    .getByRole("combobox", { name: "资料课程范围", exact: true })
    .selectOption("all");
  assert.equal(await checkedRows(library).count(), 0);
  await library
    .getByRole("checkbox", { name: "选择" + firstName, exact: true })
    .check();
  await page.locator(".course-card").filter({ hasText: longCourse }).click();
  await page
    .getByRole("button", { name: "Other-course-private.pdf", exact: true })
    .waitFor();
  assert.equal(await checkedRows(library).count(), 0);
  assert.equal(
    await firstRow(page).count(),
    0,
    "course switch restores current-course scope",
  );
});

test("paper directory: history and module return preserve course/query/page without document reload", async (t) => {
  const f = await open(t);
  const { page, library } = f;
  await firstRow(page).waitFor();
  const token = await page.evaluate(() => window.__paperLoadToken);
  await library
    .getByRole("navigation", { name: "资料分页", exact: true })
    .getByRole("button", { name: "下一页", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Lecture-11.pdf", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Lecture-11.pdf", exact: true })
    .click();
  const pagedDialog = page.getByRole("dialog", {
    name: "Lecture-11.pdf",
    exact: true,
  });
  await pagedDialog.waitFor();
  await page.keyboard.press("Escape");
  await pagedDialog.waitFor({ state: "detached" });
  assert.equal(
    await library
      .getByRole("navigation", { name: "资料分页", exact: true })
      .locator('[aria-current="page"]:visible')
      .innerText(),
    "2",
    "dialog return preserves the visible page",
  );
  await library.getByText("21 份已归档资料", { exact: true }).waitFor();
  await navigateWorkbench(page, "回忆练习");
  await page.waitForURL((url) => url.pathname.startsWith("/practice"));
  await page.goBack();
  await page
    .getByRole("button", { name: "Lecture-11.pdf", exact: true })
    .waitFor();
  assert.ok(page.url().includes("course=" + A));
  await page.goForward();
  await page.waitForURL((url) => url.pathname.startsWith("/practice"));
  await page.goBack();
  await page
    .getByRole("button", { name: "Lecture-11.pdf", exact: true })
    .waitFor();
  await search(library).fill("equilibrium");
  await firstRow(page).waitFor();
  await navigateWorkbench(page, "回忆练习");
  await page.waitForURL((url) => url.pathname.startsWith("/practice"));
  await page.goBack();
  await firstRow(page).waitFor();
  assert.equal(await search(library).inputValue(), "equilibrium");
  assert.equal(await page.evaluate(() => window.__paperLoadToken), token);
});

for (const scenario of ["loading", "empty", "retry"])
  test(`paper directory: ${scenario} state and recovery`, async (t) => {
    const f = await open(t, scenario, 390);
    const { page, library } = f;
    if (scenario === "loading") {
      await library
        .getByRole("status")
        .filter({ hasText: "正在读取本人课件" })
        .waitFor();
      await screenshot(page, "paper-directory-loading-390");
      f.release();
      await firstRow(page).waitFor();
    } else if (scenario === "empty") {
      await library
        .getByText("当前课程暂无已上传课件。", { exact: true })
        .waitFor();
      await screenshot(page, "paper-directory-empty-390");
    } else {
      const retry = page.getByRole("button", {
        name: "重新读取本人课件",
        exact: true,
      });
      await retry.waitFor();
      await screenshot(page, "paper-directory-failure-390");
      await retry.click();
      await firstRow(page).waitFor();
      assert.equal(f.reads(), 2);
      await screenshot(page, "paper-directory-retry-success-390");
    }
    await noOverflow(page);
  });

test("paper directory: account-change notification hides synthetic private material", async (t) => {
  const f = await open(t);
  const { page } = f;
  await firstRow(page).waitFor();
  // The real cross-tab listener can only discard session state.
  await page.evaluate(() => {
    const notice = new BroadcastChannel("unnc-workbench-session-v1");
    notice.postMessage({
      type: "account-changed",
      id: "99999999-9999-4999-8999-999999999999",
    });
    notice.close();
  });
  await page.waitForURL((url) => url.pathname === "/auth/login");
  assert.equal(
    await firstRow(page)
      .isVisible()
      .catch(() => false),
    false,
  );
});

test("paper directory: all-course cross-course and unassigned row dialogs preserve originating context", async (t) => {
  const { page, library } = await open(t);
  await firstRow(page).waitFor();
  const token = await page.evaluate(() => window.__paperLoadToken);
  const scope = library.getByRole("combobox", {
    name: "资料课程范围",
    exact: true,
  });
  const find = search(library);
  await scope.selectOption("all");
  for (const filename of [
    "Other-course-private.pdf",
    "Unassigned-private.pdf",
  ]) {
    await find.fill(filename);
    const row = page.getByRole("button", { name: filename, exact: true });
    await row.waitFor();
    assert.equal(
      await library.locator(".material-library-list > li").count(),
      1,
    );
    await row.click();
    const dialog = page.getByRole("dialog", { name: filename, exact: true });
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(
      new URL(page.url()).searchParams.get("course"),
      A,
      `${filename}: opening a visible all-course result must retain the originating course`,
    );
    assert.equal(await scope.inputValue(), "all");
    assert.equal(await find.inputValue(), filename);
    await row.waitFor();
    assert.equal(
      await library.locator(".material-library-list > li").count(),
      1,
    );
    assert.equal(await page.evaluate(() => window.__paperLoadToken), token);
    assert.equal(
      await row.evaluate((node) => node === document.activeElement),
      true,
    );
  }
});
