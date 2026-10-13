// Actual built Workbench UI with an explicit synthetic native auth/data/v2 bridge.
// These cases dispatch blur/focus events; they do not claim OS or real-tab coverage.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "/workspace/unnc-stage6-mobile/90-System/workbench/node_modules/playwright/index.mjs";
import { testWorker } from "/workspace/unnc-stage6-mobile/90-System/workbench/tests/browser/fixture.mjs";
import { startStage2Preview } from "/workspace/unnc-stage6-mobile/90-System/workbench/scripts/stage2-preview.mjs";
import { ALICE } from "/workspace/unnc-stage6-mobile/90-System/workbench/tests/fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "/workspace/unnc-stage6-mobile/90-System/workbench/tests/fixtures/stage2-dataset.mjs";

const app = '/workspace/unnc-stage6-mobile/90-System/workbench';
const fileSelector = ".intake-panel input[type=file]";
const draftSelector = ".intake-panel textarea";
const command =
  "node --test --test-reporter=tap --test-concurrency=1 /tmp/unnc-stage6-browser-back-audit.mjs";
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
    `/tmp/unnc-stage6-browser-back-evidence/${name}.json`,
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
    assert.equal(
      sourceBefore.status,
      "",
      "Run only on coordinator's frozen clean SHA",
    );
    if (process.env.STAGE6_EXPECTED_SOURCE_SHA)
      assert.equal(sourceBefore.head, process.env.STAGE6_EXPECTED_SOURCE_SHA);
    save("before", sourceBefore);
    worker = await testWorker();
    bridge = await startStage2Preview({
      learning: true,
      runtime: "D1",
      mode: "synthetic",
      expectedSourceRevision: sourceBefore.head,
    });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    console.log(
      "STAGE6_MOBILE_AUDIT_PROVENANCE " +
        JSON.stringify({
          head: sourceBefore.head,
          status: sourceBefore.status,
          sourceAndBuildHashCount: Object.keys(sourceBefore.hashes).length,
          dependencies: sourceBefore.dependencies,
          node: sourceBefore.node,
          command,
          limitations,
          beforeSnapshot: "/tmp/stage6-focus-scope-before.json",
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
  console.log("STAGE6_FOCUS_SCOPE_REPORT " + JSON.stringify(report));
  if (sourceBefore) {
    const sourceAfter = provenance();
    save("after", sourceAfter);
    assert.equal(sourceAfter.head, sourceBefore.head);
    assert.equal(sourceAfter.status, "");
    assert.equal(sourceAfter.node, sourceBefore.node);
    assert.deepEqual(sourceAfter.hashes, sourceBefore.hashes);
    assert.deepEqual(sourceAfter.dependencies, sourceBefore.dependencies);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(routeErrors, []);
  if (bridge) assert.deepEqual(bridge.failures, []);
});

async function subject(t, width = 1280) {
  const context = await browser.newContext({
    viewport: { width, height: width < 800 ? 844 : 900 },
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



test('browser history back cancellation preserves selected upload and restores the courses URL',{timeout:90000},async t=>{
 const {page}=await subject(t,1280);
 await page.getByRole('link',{name:'练习记录',exact:true}).click();
 await page.waitForURL(worker.url+'/history');
 await page.getByRole('link',{name:'课程与资料',exact:true}).click();
 await page.waitForURL(worker.url+'/courses');
 await page.locator(fileSelector).waitFor();await ready(page);
 await selected(page,'SYNTHETIC_BROWSER_BACK_KEEP.pdf');
 const before=await remember(page,fileSelector);
 const canceled=deferred(),dialogs=[];
 page.on('dialog',async dialog=>{dialogs.push({type:dialog.type(),message:dialog.message()});await dialog.dismiss();canceled.resolve();});
 // Real browser history traversal, not a manually dispatched popstate event.
 await page.evaluate(()=>history.back());
 await canceled.promise;
 await page.waitForURL(worker.url+'/courses');
 const after=await probe(page,fileSelector);
 retained(after,before);
 await page.screenshot({path:'/tmp/unnc-stage6-browser-back-evidence/back-cancel-keeps-file.png',fullPage:true});
 checks.push({case:'browser-history-back-cancel',dialogs,before,after});
 assert.equal(dialogs.length,1);
});
