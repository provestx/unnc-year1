// Focused UI regression on the actual built Workbench, never a copied component.
// Local Worker/D1 and optional synthetic v2 bridge only; no model/network egress.
// No auth/permission suite: this observes focus, visibility, drafts and scrolling.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { testWorker } from "./fixture.mjs";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
assert.ok(
  fs.existsSync(path.join(app, "dist/server/index.js")),
  "Build the final source first; this test does not build",
);
const evidence = path.resolve(
  process.env.FRONTEND_EVIDENCE_DIR || path.join(app, "outputs/frontend-focus"),
);
const label = process.env.FRONTEND_RUN_LABEL || "after";
fs.mkdirSync(evidence, { recursive: true });
const buildConfig = JSON.parse(
  fs.readFileSync(path.join(app, "dist/server/wrangler.json"), "utf8"),
);
assert.ok(
  buildConfig.d1_databases?.some((database) => database.binding === "DB"),
  "Requires CLOUDFLARE_DEPLOY=1 build with STUDY_ROOT set to an empty synthetic directory",
);
const worker = await testWorker();
const bridge = await startStage2Preview({ learning: true });
const executablePath =
  process.env.CHROMIUM_EXECUTABLE || chromium.executablePath();
const browser = await chromium.launch({
  executablePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  headless: true,
});
const checks = [],
  errors = [],
  external = [],
  transportCancellations = [];
const provenance = {
  sha: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  status: execFileSync("git", ["status", "--porcelain"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  browser: browser.version(),
  executablePath,
  node: process.version,
  label,
  headless: true,
  sources: Object.fromEntries(
    [
      "app/page.tsx",
      "hooks/use-stage2-access.ts",
      "components/workbench-loading-screen.tsx",
      "tests/browser/frontend-focus-usability.mjs",
      "dist/server/index.js",
      "dist/server/BUILD_ID",
    ].map((file) => [
      file,
      createHash("sha256")
        .update(fs.readFileSync(path.join(app, file)))
        .digest("hex"),
    ]),
  ),
  limitations:
    "Built Workbench UI; admin uses real synthetic Worker auth. Independent account UI uses explicit synthetic auth/data/v2 bridge. This is not auth integration acceptance. OS app switching is represented by blur/focus; real browser tab activation is also exercised.",
};
const chunkDir = path.join(app, "dist/client/_next/static/chunks");
provenance.builtPageChunks = Object.fromEntries(
  fs
    .readdirSync(chunkDir)
    .filter((file) => /^page-.*\.js$/.test(file))
    .map((file) => [
      file,
      createHash("sha256")
        .update(fs.readFileSync(path.join(chunkDir, file)))
        .digest("hex"),
    ]),
);
function saveReport() {
  fs.writeFileSync(
    path.join(evidence, `${label}-focus-report.json`),
    JSON.stringify(
      {
        provenance,
        checks,
        errors,
        external,
        transportCancellations,
        bridgeFailures: bridge.failures,
      },
      null,
      2,
    ) + "\n",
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
    // A canceled client request has already been handled by Playwright. Record
    // that UI-driven abort, without converting it into an unhandled test error.
    if (!/Route is already handled|has been closed/i.test(error.message))
      throw error;
    transportCancellations.push({
      path: new URL(route.request().url()).pathname,
      error: error.message,
    });
  }
}
async function capture(page, name) {
  await page.screenshot({
    path: path.join(evidence, `${label}-focus-${name}.png`),
    fullPage: true,
  });
}
async function context() {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await ctx.route("**/*", async (route) => {
    if (
      ![worker.url, bridge.origin].includes(
        new URL(route.request().url()).origin,
      )
    ) {
      external.push(route.request().url());
      return route.abort();
    }
    try {
      await route.continue();
    } catch (error) {
      if (!/Route is already handled|has been closed/i.test(error.message))
        throw error;
      transportCancellations.push({
        path: new URL(route.request().url()).pathname,
        error: error.message,
      });
    }
  });
  await ctx.addInitScript(() => {
    window.__focusEvents = [];
    for (const name of ["blur", "focus"])
      window.addEventListener(name, (event) =>
        window.__focusEvents.push({
          name,
          visibility: document.visibilityState,
          trusted: event.isTrusted,
        }),
      );
    document.addEventListener("visibilitychange", (event) =>
      window.__focusEvents.push({
        name: "visibilitychange",
        visibility: document.visibilityState,
        trusted: event.isTrusted,
      }),
    );
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  return { ctx, page };
}
async function login(page) {
  await page.goto(worker.url + "/auth/login");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("synthetic-admin-only");
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
}
async function probe(page, selector) {
  return page.evaluate((sel) => {
    const input = document.querySelector(sel);
    return {
      loader: Boolean(
        document.querySelector("[data-workbench-loading-screen]"),
      ),
      sameInput: input === window.__focusOriginalInput,
      originalConnected: window.__focusOriginalInput?.isConnected === true,
      value: input?.value ?? null,
      files:
        input instanceof HTMLInputElement
          ? [...(input.files || [])].map((file) => file.name)
          : [],
      scrollY,
      sameUrl: location.href === window.__focusOriginalUrl,
      visible: Boolean(input && input.getClientRects().length),
      events: window.__focusEvents,
    };
  }, selector);
}
async function remember(page, selector) {
  await page.locator(selector).evaluate((element) => {
    window.__focusOriginalInput = element;
    window.__focusOriginalUrl = location.href;
    element.scrollIntoView({ block: "center" });
  });
  await page.evaluate(() =>
    scrollTo(
      0,
      Math.min(320, document.documentElement.scrollHeight - innerHeight),
    ),
  );
  await page.waitForTimeout(50);
  return probe(page, selector);
}
async function holdAuth(page, responseBody) {
  const arrived = deferred(),
    release = deferred();
  const running = [];
  const handler = (route) => {
    const job = (async () => {
      const response = responseBody ? null : await route.fetch();
      arrived.resolve();
      await release.promise;
      try {
        await deliver(
          route,
          responseBody ? { json: responseBody } : { response },
        );
      } catch (error) {
        // The page deliberately aborts superseded focus checks; their outcome
        // cannot update the UI. All other callback errors remain test failures.
        if (
          !/canceled|cancelled|closed|invalid interception|no resource/i.test(
            error.message,
          )
        )
          throw error;
      }
    })();
    running.push(job);
    return job;
  };
  await page.route("**/auth/me", handler);
  return {
    arrived: arrived.promise,
    async close() {
      release.resolve();
      await Promise.all(running);
      await page.unroute("**/auth/me", handler);
    },
  };
}
async function trigger(page, name) {
  await page.evaluate((event) => {
    window.__focusClockReal ??= Date.now.bind(Date);
    window.__focusClockOffset = (window.__focusClockOffset || 0) + 60_001;
    Date.now = () => window.__focusClockReal() + window.__focusClockOffset;
    if (event === "visibilitychange") {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.visibilityState;
    } else {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    }
  }, name);
}
async function cycle(page, selector, name, before, body) {
  const held = await holdAuth(page, body);
  try {
    await trigger(page, name);
    await held.arrived;
    await page.waitForTimeout(80);
    const pending = await probe(page, selector);
    await capture(page, `${name}-pending-${checks.length}`);
    await held.close();
    await page.waitForFunction(
      () =>
        !document.documentElement.hasAttribute("data-workbench-revalidating"),
    );
    const after = await probe(page, selector);
    checks.push({
      name,
      before,
      pending,
      after,
      pass:
        !pending.loader &&
        pending.visible &&
        pending.sameInput &&
        pending.sameUrl &&
        after.sameInput &&
        after.value === before.value &&
        Math.abs(pending.scrollY - before.scrollY) <= 1 &&
        Math.abs(after.scrollY - before.scrollY) <= 1,
    });
    saveReport();
  } finally {
    await held.close();
  }
}

try {
  const { ctx, page } = await context();
  await login(page);
  await page.goto(worker.url + "/practice/mastery");
  const selector = ".answer-input";
  await page.getByRole("button", { name: "开始掌握检测", exact: true }).click();
  await page.locator(selector).waitFor();
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  await page.locator(selector).fill("SYNTHETIC_UNSAVED_FOCUS_ANSWER");
  const before = await remember(page, selector);
  await capture(page, "admin-draft-ready");
  for (const name of ["focus", "visibilitychange", "focus", "visibilitychange"])
    await cycle(page, selector, name, before);
  // Browser foreground activation drives Chromium's real focus/visibility
  // events, separately from the deterministic event pairs above.
  const held = await holdAuth(page),
    focusClients = [];
  try {
    const other = await ctx.newPage();
    await other.goto("about:blank");
    // Playwright enables always-focused emulation on every Chromium page.
    // Disable only that tool override here: bringToFront must produce the
    // browser's own trusted blur/focus events, rather than dispatched JS events.
    focusClients.push(
      ...(await Promise.all([
        ctx.newCDPSession(page),
        ctx.newCDPSession(other),
      ])),
    );
    for (const client of focusClients)
      await client.send("Emulation.setFocusEmulationEnabled", {
        enabled: false,
      });
    await page.bringToFront();
    const eventStart = await page.evaluate(() => {
      window.__focusClockOffset += 60_001;
      return window.__focusEvents.length;
    });
    await other.bringToFront();
    const background = await page.evaluate(() => ({
      visibility: document.visibilityState,
      focused: document.hasFocus(),
    }));
    await page.bringToFront();
    const started = await Promise.race([
      held.arrived.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 1200)),
    ]);
    const pending = await probe(page, selector);
    const tabEvents = pending.events.slice(eventStart),
      trustedTransition =
        !background.focused &&
        ["blur", "focus"].every((name) =>
          tabEvents.some((event) => event.name === name && event.trusted),
        );
    await capture(page, "real-tab-return-pending");
    await held.close();
    await page.waitForFunction(
      () =>
        !document.documentElement.hasAttribute("data-workbench-revalidating"),
    );
    const after = await probe(page, selector);
    checks.push({
      name: "real-browser-tab-return",
      before,
      pending,
      after,
      eventStarted: started,
      tabEvents,
      background,
      trustedTransition,
      pass:
        started &&
        trustedTransition &&
        !pending.loader &&
        pending.visible &&
        pending.sameInput &&
        after.value === before.value &&
        Math.abs(after.scrollY - before.scrollY) <= 1,
    });
    saveReport();
    await other.close();
  } finally {
    await held.close();
    if (focusClients[0]) {
      await focusClients[0].send("Emulation.setFocusEmulationEnabled", {
        enabled: true,
      });
      await focusClients[0].detach();
    }
  }
  // An unavailable silent check keeps only the prior confirmed identity and
  // draft usable. It retries once; server-side authorization still owns writes.
  await page.locator(selector).focus();
  const focusBefore = await page.locator(selector).evaluate((input) => ({
    start: input.selectionStart,
    end: input.selectionEnd,
  }));
  let failedRequests = 0;
  const failureHandler = (route) => {
    failedRequests++;
    return deliver(route, {
      status: 503,
      json: { error: "SYNTHETIC_SESSION_CHECK_UNAVAILABLE" },
    });
  };
  await page.route("**/auth/me", failureHandler);
  const firstFailure = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/auth/me" &&
      response.status() === 503,
  );
  await trigger(page, "focus");
  await firstFailure;
  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/auth/me" &&
      response.status() === 503,
  );
  await page.waitForTimeout(1200);
  assert.equal(failedRequests, 2);
  assert.equal(await page.locator(selector).isVisible(), true);
  assert.equal(
    await page
      .locator(
        "html[data-workbench-revalidating],html[data-workbench-session-hidden]",
      )
      .count(),
    0,
  );
  assert.deepEqual(
    await page.locator(selector).evaluate((input) => ({
      start: input.selectionStart,
      end: input.selectionEnd,
    })),
    focusBefore,
  );
  assert.equal(
    await page
      .locator(selector)
      .evaluate((input) => document.activeElement === input),
    true,
  );
  const failed = await probe(page, selector);
  await capture(page, "silent-session-check-unavailable-retained");
  await page.unroute("**/auth/me", failureHandler);
  const fresh = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/auth/me" &&
      response.status() === 200,
  );
  await trigger(page, "focus");
  await fresh;
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  const recovered = await probe(page, selector);
  checks.push({
    name: "silent-error-one-retry-and-same-account-recovery",
    failedRequests,
    failed,
    recovered,
    pass:
      failed.originalConnected &&
      failed.sameInput &&
      failed.visible &&
      !failed.loader &&
      failed.value === before.value &&
      recovered.sameInput &&
      recovered.value === before.value,
  });
  saveReport();
  await page.unrouteAll({ behavior: "wait" });
  await ctx.close();

  const user = await context();
  await login(user.page);
  const token = bridge.fixture.tokens.get(ALICE);
  const userSession = {
    account: { id: ALICE, username: "provestx", role: "user" },
    csrfToken: await bridge.fixture.api.tokenHash("csrf:" + token),
    accountPreview: true,
  };
  await user.page.route("**/auth/me", (route) =>
    deliver(route, { json: userSession }),
  );
  await user.page.route("**/api/local/data", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await deliver(route, {
      json: {
        ...data,
        account: userSession.account,
        userRole: "user",
        accountPreview: true,
      },
    });
  });
  await user.page.route("**/api/local/v2/**", async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: bridge.origin + url.pathname + url.search,
      headers: {
        ...route.request().headers(),
        cookie: "workbench-local=" + token,
      },
    });
    await deliver(route, { response });
  });
  await user.page.goto(worker.url + "/courses");
  const fileSelector = ".intake-panel input[type=file]";
  await user.page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  await user.page
    .getByRole("button", { name: "上传资料", exact: true })
    .click();
  await user.page
    .getByRole("dialog", { name: "上传资料", exact: true })
    .waitFor();
  await user.page.locator(fileSelector).waitFor();
  await user.page.locator(fileSelector).setInputFiles({
    name: "synthetic-focus.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  const fileBefore = await remember(user.page, fileSelector);
  await capture(user.page, "independent-upload-selected-ready");
  await cycle(user.page, fileSelector, "focus", fileBefore, userSession);
  await capture(user.page, "independent-upload-after-focus");
  // Keep this context alive until final browser disposal: focus intentionally
  // aborts v2 reads, and awaiting their route teardown can outlive the client.

  const initial = await context();
  await login(initial.page);
  const auth = await holdAuth(initial.page);
  const dataArrival = deferred(),
    dataRelease = deferred();
  const dataHandler = async (route) => {
    const response = await route.fetch();
    dataArrival.resolve();
    await dataRelease.promise;
    await deliver(route, { response });
  };
  await initial.page.route("**/api/local/data", dataHandler);
  await initial.page.goto(worker.url + "/practice/mastery");
  await Promise.all([auth.arrived, dataArrival.promise]);
  await initial.page
    .locator("#workbench-session-validation")
    .evaluate((element) => {
      window.__initialScreen = element;
    });
  await trigger(initial.page, "focus");
  await trigger(initial.page, "visibilitychange");
  await capture(initial.page, "initial-blur-still-loading");
  const sameScreen = await initial.page.evaluate(
    () =>
      window.__initialScreen ===
      document.querySelector("#workbench-session-validation"),
  );
  dataRelease.resolve();
  await auth.close();
  await initial.page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  await initial.page
    .getByRole("button", { name: "开始掌握检测", exact: true })
    .click();
  await initial.page.locator(selector).waitFor();
  checks.push({
    name: "initial-blur-eventually-completes-once",
    pass: sameScreen,
    sameScreen,
  });
  saveReport();
  await capture(initial.page, "initial-blur-completed");
  await initial.page.unrouteAll({ behavior: "wait" });
  await initial.ctx.close();
} finally {
  const report = {
    provenance,
    checks,
    errors,
    external,
    transportCancellations,
    bridgeFailures: bridge.failures,
  };
  fs.writeFileSync(
    path.join(evidence, `${label}-focus-report.json`),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: checks.filter((check) => check.pass).length,
      skipped: checks.filter((check) => check.skipped).length,
      checks: checks.map(
        ({
          name,
          pass,
          eventStarted,
          tabEvents,
          background,
          trustedTransition,
        }) => ({
          name,
          pass,
          eventStarted,
          tabEvents,
          background,
          trustedTransition,
        }),
      ),
      errors,
      external,
      bridgeFailures: bridge.failures,
      evidence,
    }),
  );
  await browser.close();
  await bridge.close();
  await worker.close();
}
assert.deepEqual(errors, []);
assert.deepEqual(external, []);
assert.deepEqual(bridge.failures, []);
assert.equal(checks.length, 8);
assert.ok(
  checks.every((check) => check.pass),
  "Focus usability regression; inspect the report and screenshots",
);
