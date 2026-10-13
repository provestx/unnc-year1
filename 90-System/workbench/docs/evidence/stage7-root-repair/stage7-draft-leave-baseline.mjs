// Actual built Workbench UI with an explicit synthetic native auth/data/v2 bridge.
// These cases dispatch blur/focus events; they do not claim OS or real-tab coverage.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "/workspace/unnc-year1/90-System/workbench/node_modules/playwright/index.mjs";
import { testWorker } from "/workspace/unnc-year1/90-System/workbench/tests/browser/fixture.mjs";
import { startStage2Preview } from "/workspace/unnc-year1/90-System/workbench/scripts/stage2-preview.mjs";
import { ALICE } from "/workspace/unnc-year1/90-System/workbench/tests/fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "/workspace/unnc-year1/90-System/workbench/tests/fixtures/stage2-dataset.mjs";

const app = "/workspace/unnc-year1/90-System/workbench";
const fileSelector = ".intake-panel input[type=file]";
const draftSelector = ".intake-panel textarea";
const command =
  "node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage7-draft-leave.mjs";
const limitations =
  "Actual built React UI and disposable local Worker/D1. Native account auth/data/v2 responses are an explicit synthetic bridge, not public auth integration acceptance. Only dispatched blur/focus events are covered; OS switching and real tab activation are unverified.";
const errors = [],
  external = [],
  cancellations = [],
  routeErrors = [],
  checks = [];
let worker, bridge, browser, sourceBefore;
const contexts = new Set();
const pendingRoutes = new Map();
const releases = new Set();
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function provenance() {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "app",
      "hooks",
      "lib",
      "cloud",
      "components",
      "scripts/stage2-preview.mjs",
      "tests/fixtures",
      "tests/browser/fixture.mjs",
      "tests/browser/worker-runtime.mjs",
      "tests/browser/frontend-focus-usability.mjs",
      "tests/browser/stage6-focus-scope.mjs",
      "package.json",
      "package-lock.json",
    ],
    { cwd: app, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  files.push(
    "dist/server/index.js",
    "dist/server/BUILD_ID",
    "dist/server/wrangler.json",
  );
  const chunkDir = "dist/client/_next/static/chunks";
  files.push(
    ...fs
      .readdirSync(path.join(app, chunkDir))
      .filter((file) => /^page-.*\.js$/.test(file))
      .map((file) => `${chunkDir}/${file}`),
  );
  const dependencies = Object.fromEntries(
    [
      "playwright",
      "react",
      "react-dom",
      "vinext",
      "vite",
      "wrangler",
      "miniflare",
      "zod",
    ].map((name) => {
      const bytes = fs.readFileSync(
        path.join(app, "node_modules", name, "package.json"),
      );
      return [
        name,
        { version: JSON.parse(bytes).version, sha256: hash(bytes) },
      ];
    }),
  );
  return {
    head: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: app,
      encoding: "utf8",
    }).trim(),
    status: execFileSync("git", ["status", "--porcelain"], {
      cwd: app,
      encoding: "utf8",
    }).trim(),
    hashes: Object.fromEntries(
      [...new Set(files)]
        .sort()
        .map((file) => [file, hash(fs.readFileSync(path.join(app, file)))]),
    ),
    dependencies,
    node: process.version,
    command,
    limitations,
  };
}
function save(name, value) {
  fs.writeFileSync(
    `/tmp/stage7-draft-leave-baseline-${name}.json`,
    JSON.stringify(value, null, 2) + "\n",
  );
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function deliver(route, options) {
  try {
    await route.fulfill(options);
  } catch (error) {
    if (
      !/Route is already handled|has been closed|invalid interception|No resource with given identifier/i.test(
        error.message,
      )
    )
      throw error;
    cancellations.push({
      path: new URL(route.request().url()).pathname,
      error: error.message,
    });
  }
}
function trackedRoute(context, handler) {
  return (route) => {
    const pending = pendingRoutes.get(context);
    const work = Promise.resolve()
      .then(() => handler(route))
      .catch(async (error) => {
        const detail = {
          path: new URL(route.request().url()).pathname,
          error: error.message,
        };
        if (
          /net::ERR_ABORTED|Request was aborted|Route is already handled|invalid interception|No resource with given identifier/i.test(
            error.message,
          )
        ) {
          cancellations.push(detail);
          return;
        }
        // A disposed request context is a teardown failure, not a cancellation.
        // Record and fail the suite in after instead of leaking an unhandled
        // rejection outside Node's test lifetime.
        routeErrors.push(detail);
        try {
          await route.abort("failed");
        } catch (abortError) {
          if (
            /Route is already handled|has been closed|invalid interception/i.test(
              abortError.message,
            )
          )
            cancellations.push({ ...detail, error: abortError.message });
          else routeErrors.push({ ...detail, error: abortError.message });
        }
      });
    pending.add(work);
    void work.then(() => pending.delete(work));
    return work;
  };
}
async function drainRoutes(context) {
  const pending = pendingRoutes.get(context);
  while (pending?.size) await Promise.all([...pending]);
  for (const page of context.pages())
    await page.unrouteAll({ behavior: "wait" });
  await context.unrouteAll({ behavior: "wait" });
  while (pending?.size) await Promise.all([...pending]);
}
before(
  async () => {
    assert.ok(
      fs.existsSync(path.join(app, "dist/server/index.js")),
      "Build frozen source first; this test never builds",
    );
    const config = JSON.parse(
      fs.readFileSync(path.join(app, "dist/server/wrangler.json"), "utf8"),
    );
    assert.ok(
      config.d1_databases?.some((db) => db.binding === "DB"),
      "Requires CLOUDFLARE_DEPLOY=1 build with STUDY_ROOT set to empty synthetic directory",
    );
    sourceBefore = provenance();
    assert.equal(sourceBefore.head,"b599459999100a10846cb9f1a6a943946f7406d1");
    if (process.env.STAGE7_EXPECTED_SOURCE_SHA)
      assert.equal(sourceBefore.head, process.env.STAGE7_EXPECTED_SOURCE_SHA);
    save("before", sourceBefore);
    worker = await testWorker();
    bridge = await startStage2Preview({
      learning: true,
      runtime: "D1",
      mode: "synthetic",
    });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    console.log(
      "STAGE7_DRAFT_LEAVE_PROVENANCE " +
        JSON.stringify({
          head: sourceBefore.head,
          status: sourceBefore.status,
          sourceAndBuildHashCount: Object.keys(sourceBefore.hashes).length,
          dependencies: sourceBefore.dependencies,
          node: sourceBefore.node,
          command,
          limitations,
          beforeSnapshot: "/tmp/stage7-draft-leave-baseline-before.json",
          browser: browser.version(),
          preview: bridge.metadata,
        }),
    );
  },
  { timeout: 90000 },
);

after(async () => {
  for (const release of releases) release();
  for (const context of contexts) {
    await drainRoutes(context);
    await context.close();
  }
  await browser?.close();
  await bridge?.close();
  await worker?.close({ failed: errors.length > 0 || external.length > 0 });
  const report = {
    checks,
    errors,
    external,
    cancellations,
    routeErrors,
    bridgeFailures: bridge?.failures,
    browser: browser?.version(),
    command,
    limitations,
  };
  save("report", report);
  console.log("STAGE7_DRAFT_LEAVE_REPORT " + JSON.stringify(report));
  if (sourceBefore) {
    const sourceAfter = provenance();
    save("after", sourceAfter);
    assert.equal(sourceAfter.head, sourceBefore.head);
    assert.equal(sourceAfter.head,"b599459999100a10846cb9f1a6a943946f7406d1");
    assert.equal(sourceAfter.node, sourceBefore.node);
    assert.deepEqual(sourceAfter.hashes, sourceBefore.hashes);
    assert.deepEqual(sourceAfter.dependencies, sourceBefore.dependencies);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(routeErrors, []);
  if (bridge) assert.deepEqual(bridge.failures, []);
});

async function subject(t) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  contexts.add(context);
  pendingRoutes.set(context, new Set());
  await context.route(
    "**/*",
    trackedRoute(context, async (route) => {
      const origin = new URL(route.request().url()).origin;
      if (![worker.url, bridge.origin].includes(origin)) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  // The isolated built Worker requires a cookie before the explicit native bridge.
  await page.goto(worker.url + "/auth/login");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("synthetic-admin-only");
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  const token = bridge.fixture.tokens.get(ALICE);
  const session = {
    account: { id: ALICE, username: "provestx", role: "user" },
    csrfToken: await bridge.fixture.api.tokenHash("csrf:" + token),
    accountPreview: true,
  };
  const control = {
    authCount: 0,
    meCount: 0,
    status: 200,
    patch: null,
    hold: null,
    loginHold: null,
    mutations: [],
    principal: null,
  };
  await page.route(
    "**/auth/me",
    trackedRoute(context, async (route) => {
      control.authCount++;
      await deliver(route, { json: session });
    }),
  );
  await page.route(
    "**/api/local/data",
    trackedRoute(context, async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await deliver(route, {
        json: {
          ...data,
          account: session.account,
          userRole: "user",
          accountPreview: true,
        },
      });
    }),
  );
  await page.route(
    "**/api/local/v2/**",
    trackedRoute(context, async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        control.mutations.push({
          path: url.pathname,
          method: request.method(),
        });
      const response = await route.fetch({
        url: bridge.origin + url.pathname + url.search,
        headers: {
          ...request.headers(),
          origin: bridge.origin,
          cookie: "workbench-local=" + token,
        },
      });
      if (url.pathname !== "/api/local/v2/me")
        return deliver(route, { response });
      control.meCount++;
      assert.equal(
        response.status(),
        200,
        "Trusted synthetic bridge principal must be valid",
      );
      assert.equal(response.headers()["x-stage2-model-mode"], "synthetic");
      const value = await response.json();
      control.principal = value;
      const hold = control.hold;
      if (hold) {
        hold.arrived.resolve();
        await hold.release.promise;
      }
      const headers = { ...response.headers() };
      delete headers["content-length"];
      delete headers["content-encoding"];
      await deliver(route, {
        status: control.status,
        headers,
        json:
          control.status === 200
            ? control.patch
              ? control.patch(value)
              : value
            : { error: "SYNTHETIC_SCOPE_RESPONSE_ONLY" },
      });
    }),
  );
  await page.route(
    "**/auth/login",
    trackedRoute(context, async (route) => {
      if (control.loginHold && route.request().isNavigationRequest()) {
        control.loginHold.arrived.resolve();
        await control.loginHold.release.promise;
      }
      await route.continue();
    }),
  );
  t.after(async () => {
    control.hold?.release.resolve();
    control.loginHold?.release.resolve();
    if (!page.isClosed()) {
      const storage = await page.evaluate(async () => ({
        local: Object.entries(localStorage),
        session: Object.entries(sessionStorage),
        databases: (await indexedDB.databases()).map((db) => db.name),
      }));
      assert.deepEqual(storage, { local: [], session: [], databases: [] });
    }
    await drainRoutes(context);
    await context.close();
    contexts.delete(context);
  });
  await page.goto(worker.url + "/courses");
  await page.locator(fileSelector).waitFor();
  await ready(page);
  return { page, control };
}
async function ready(page) {
  await page.waitForFunction(
    () =>
      !document.documentElement.hasAttribute("data-workbench-revalidating") &&
      !document.documentElement.hasAttribute("data-workbench-session-hidden"),
  );
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
}
async function focus(page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
}
function holdMe(control) {
  const hold = { arrived: deferred(), release: deferred() };
  control.hold = hold;
  const release = () => {
    hold.release.resolve();
    if (control.hold === hold) control.hold = null;
  };
  releases.add(release);
  return { arrived: hold.arrived.promise, release };
}
async function remember(page, selector) {
  await page.locator(selector).evaluate((element) => {
    window.__scopeInput = element;
    window.__scopeUrl = location.href;
    element.scrollIntoView({ block: "center" });
  });
  await page.evaluate(() =>
    scrollTo(
      0,
      Math.min(
        320,
        Math.max(0, document.documentElement.scrollHeight - innerHeight),
      ),
    ),
  );
  return probe(page, selector);
}
async function probe(page, selector) {
  return page.evaluate((sel) => {
    const input = document.querySelector(sel);
    return {
      same: input === window.__scopeInput,
      connected: window.__scopeInput?.isConnected === true,
      sameUrl: location.href === window.__scopeUrl,
      value: input?.value ?? null,
      files:
        input instanceof HTMLInputElement
          ? [...(input.files || [])].map((file) => file.name)
          : [],
      scrollY,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
      direction: input?.selectionDirection ?? null,
      focused: document.activeElement === input,
      hidden: input ? getComputedStyle(input).visibility === "hidden" : true,
      inert: Boolean(input?.closest("[inert]")),
      pending: document.documentElement.hasAttribute(
        "data-workbench-revalidating",
      ),
      sessionHidden: document.documentElement.hasAttribute(
        "data-workbench-session-hidden",
      ),
    };
  }, selector);
}
function retained(actual, expected, caret = false) {
  assert.equal(actual.same, true);
  assert.equal(actual.connected, true);
  assert.equal(actual.sameUrl, true);
  assert.equal(actual.value, expected.value);
  assert.deepEqual(actual.files, expected.files);
  assert.equal(actual.scrollY, expected.scrollY);
  if (caret)
    for (const field of ["start", "end", "direction", "focused"])
      assert.equal(actual[field], expected[field], field);
}
async function selected(page, name) {
  await page.locator(fileSelector).setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
}

async function editableDraft(page) {
  await selected(page, "SYNTHETIC_LEAVE.pdf");
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "核对整理草稿", exact: true })
    .waitFor();
  const textarea = page.locator(".intake-panel .intake-task textarea");
  await textarea.waitFor({ timeout: 40000 });
  return textarea;
}

test(
  "root leave cancellation preserves A, unchanged content does not repeat, changed B asks a new decision",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t),
      textarea = await editableDraft(page);
    await textarea.fill("SYNTHETIC_DRAFT_A");
    const originalUrl = page.url(),
      dialogs = [],
      dialogErrors = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss().catch((error) => dialogErrors.push(error.message));
    });
    const nav = page.getByRole("link", { name: "任务中心", exact: true });
    await nav.click();
    assert.equal(dialogs.length, 1);
    assert.equal(page.url(), originalUrl);
    assert.equal(await textarea.inputValue(), "SYNTHETIC_DRAFT_A");
    const mutations = control.mutations.length;
    await nav.click();
    assert.equal(dialogs.length, 1);
    assert.equal(page.url(), originalUrl);
    await textarea.fill("SYNTHETIC_DRAFT_B_CHANGED");
    await nav.click();
    assert.equal(dialogs.length, 2, "Changed draft needs a new leave decision");
    assert.equal(page.url(), originalUrl);
    assert.equal(await textarea.inputValue(), "SYNTHETIC_DRAFT_B_CHANGED");
    await nav.click();
    assert.equal(dialogs.length, 2);
    assert.equal(page.url(), originalUrl);
    assert.equal(control.mutations.length, mutations);
    assert.deepEqual(dialogErrors, []);
    checks.push({
      case: "cancel-A-change-B",
      dialogCount: dialogs.length,
      preservedB: true,
      extraWrites: 0,
    });
  },
);

test(
  "changing selected tasks changes the root leave version without saving or dropping the draft",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t),
      textarea = await editableDraft(page);
    const retained = await textarea.inputValue(),
      originalUrl = page.url(),
      dialogs = [],
      failures = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss().catch((error) => failures.push(error.message));
    });
    const nav = page.getByRole("link", { name: "任务中心", exact: true });
    await nav.click();
    assert.equal(dialogs.length, 1);
    const mutations = control.mutations.length;
    await page.locator(".intake-task input[type=checkbox]").first().uncheck();
    await nav.click();
    assert.equal(dialogs.length, 2, "Task selection needs a new decision");
    assert.equal(page.url(), originalUrl);
    assert.equal(await textarea.inputValue(), retained);
    assert.equal(control.mutations.length, mutations);
    assert.deepEqual(failures, []);
  },
);

test(
  "a different file selection with identical metadata gets a new page-memory leave version",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t),
      dialogs = [],
      failures = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss().catch((error) => failures.push(error.message));
    });
    const input = page.locator(fileSelector),
      nav = page.getByRole("link", { name: "任务中心", exact: true }),
      originalUrl = page.url();
    const first = Buffer.from(textPdf());
    const second = Buffer.from(first);
    second[second.length - 1] ^= 1;
    await input.setInputFiles({
      name: "SYNTHETIC_SAME.pdf",
      mimeType: "application/pdf",
      buffer: first,
    });
    await nav.click();
    assert.equal(dialogs.length, 1);
    await nav.click();
    assert.equal(dialogs.length, 1);
    await input.setInputFiles({
      name: "SYNTHETIC_SAME.pdf",
      mimeType: "application/pdf",
      buffer: second,
    });
    await nav.click();
    assert.equal(
      dialogs.length,
      2,
      "File identity must not collapse to metadata or empty JSON",
    );
    assert.equal(page.url(), originalUrl);
    assert.equal(await input.evaluate((e) => e.files.length), 1);
    assert.equal(control.mutations.length, 0);
    assert.deepEqual(failures, []);
  },
);
