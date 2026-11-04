// Built Worker + disposable local D1 + headless Chromium, synthetic accounts only.
// Auth failures are injected in one tab; shared-cookie identity uses real HTTP.
// Run after the final source build. This suite never builds or deploys anything.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { readCurrentVersion } from "../../build/version-plugin.mjs";
import { taskRouteId } from "../../lib/workbench-state.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../..");
for (const name of ["dist/server/index.js", "dist/server/wrangler.json"])
  assert.ok(
    fs.existsSync(path.join(app, name)),
    "Build the final source before running session revalidation; implicit builds are forbidden",
  );
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const state = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-account-preview-revalidation-"),
);
fs.chmodSync(state, 0o700);
const evidence = path.resolve(
    process.env.BROWSER_EVIDENCE_DIR ||
      path.join(app, "outputs/session-revalidation"),
  ),
  env = { ...process.env, ACCOUNT_PREVIEW_STATE: state };
for (const key of Object.keys(env))
  if (/TOKEN|SECRET|PASSWORD|API_KEY|CLOUDFLARE_ACCOUNT/i.test(key))
    delete env[key];
fs.mkdirSync(evidence, { recursive: true });
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const selected = server.address().port;
    assert.notEqual(selected, 5173, "Never use the user's preview port");
    server.close((error) => (error ? reject(error) : resolve(selected)));
  });
});
const origin = "http://localhost:" + port,
  log = fs.openSync(path.join(state, "launcher.log"), "w", 0o600),
  launcher = spawn(
    process.execPath,
    [path.join(app, "scripts/account-preview.mjs"), "--port", String(port)],
    { cwd: app, env, detached: true, stdio: ["ignore", log, log] },
  );
let browser,
  credentials = {},
  failed = true;
const secrets = [],
  checks = [],
  cases = [],
  pageErrors = [],
  taskPath = "/tasks/33333333333343338333333333333331",
  privateSelectors =
    ".account-topbar,.account-preview-banner,.account-today,.profile," +
    ".reader-dialog,.markdown-reader,.pdf-pages,.history-view," +
    ".task-detail-view,.task-rich-body,.course-card,.task-center-card," +
    ".pdf-workspace,.files-panel,.practice-workspace,.answer-input,.task-row",
  onlyCase = process.env.SESSION_REVALIDATION_CASE;
assert.ok(
  !onlyCase ||
    [
      "late-task",
      "initial-loading",
      "initial-cached",
      "maintenance",
      "remaining",
      "bfcache",
      "mismatch",
      "focus-stability",
      "shell-tail",
    ].includes(onlyCase),
  "Unknown targeted test case",
);
function safe(value) {
  let result = String(value);
  for (const secret of secrets)
    if (secret)
      result = result.replaceAll(secret, "[synthetic secret redacted]");
  return result;
}
async function ready() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null)
      throw new Error("Isolated preview exited before readiness");
    try {
      const response = await fetch(origin + "/auth/login", {
          signal: AbortSignal.timeout(1500),
        }),
        html = await response.text();
      if (
        response.status === 200 &&
        response.headers.get("X-Workbench-Version") === readCurrentVersion() &&
        html.includes("未发布的隔离预览")
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Isolated account preview did not become ready");
}
async function stop() {
  const kill = (signal) => {
    try {
      process.kill(-launcher.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  if (launcher.exitCode === null && launcher.signalCode === null)
    await new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      launcher.once("exit", done);
      kill("SIGTERM");
      timer = setTimeout(() => {
        kill("SIGKILL");
        done();
      }, 4000);
    });
  else kill("SIGTERM");
  fs.closeSync(log);
}
async function login(page, username) {
  await page.goto(origin + "/auth/login");
  assert.ok(
    ["alice_demo", "bob_demo"].includes(username),
    "Known synthetic account required",
  );
  await page
    .getByLabel("邮箱", { exact: true })
    .fill(username + "@example.invalid");
  await page.getByLabel("密码", { exact: true }).fill(credentials[username]);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page
    .locator(
      ".page-heading:visible, .today-workspace:visible, .retired-feature-note:visible",
    )
    .first()
    .waitFor();
}
async function backendAccount(context, username) {
  // APIRequestContext shares the real browser cookie jar. Never print its token.
  const response = await context.request.get(origin + "/auth/me");
  assert.equal(response.status(), 200);
  const session = await response.json();
  assert.equal(session.account?.username, username);
  assert.equal(session.account?.role, "user");
  const dataResponse = await context.request.get(origin + "/api/local/data");
  assert.equal(dataResponse.status(), 200);
  const data = await dataResponse.json();
  assert.equal(data.account?.username, username);
  assert.equal(data.account?.id, session.account.id);
  assert.deepEqual(
    data.courses.map((course) => course.id),
    [username === "alice_demo" ? "MATH" : "ECON"],
  );
  return session.account.username;
}
async function aliceTab(username = "alice_demo") {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  await context.addInitScript(() => {
    globalThis.BroadcastChannel = undefined;
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => pageErrors.push(safe(error.message)));
  await login(page, username);
  await backendAccount(context, username);
  const initialSession = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/auth/me" &&
      response.request().method() === "GET" &&
      response.status() === 200,
  );
  await page.goto(origin + taskPath);
  assert.equal(
    (await (await initialSession).json()).account?.username,
    username,
  );
  await page.locator(".task-rich-body").waitFor();
  assert.match(
    await page.locator(".task-rich-body").innerText(),
    username === "alice_demo" ? /ALICE_ONLY_SYNTHETIC/ : /BOB_ONLY_SYNTHETIC/,
  );
  assert.equal(await page.evaluate(() => typeof BroadcastChannel), "undefined");
  await suppressTabEvents(page);
  return { context, page };
}
async function suppressTabEvents(page) {
  // Block incidental headless tab events while changing the shared cookie. The
  // test then deliberately permits and observes one focus/visibility check.
  await page.evaluate(() => {
    window.__allowSessionProbe = false;
    const suppress = (event) => {
      if (!window.__allowSessionProbe) event.stopImmediatePropagation();
    };
    window.addEventListener("focus", suppress, true);
    document.addEventListener("visibilitychange", suppress, true);
  });
}
async function alicePdfTab(username = "alice_demo") {
  const { context, page } = await aliceTab(username),
    response = await context.request.get(origin + "/api/local/data"),
    data = await response.json(),
    pdf = data.courses[0].files.find((file) => file.path.endsWith(".pdf"));
  assert.equal(response.status(), 200);
  assert.ok(pdf, "The isolated Alice fixture must include a PDF");
  const initialSession = page.waitForResponse(
    (result) =>
      new URL(result.url()).pathname === "/auth/me" &&
      result.request().method() === "GET" &&
      result.status() === 200,
  );
  await page.goto(
    origin +
      "/courses?course=" +
      data.courses[0].id +
      "&file=" +
      encodeURIComponent(pdf.path),
  );
  assert.equal(
    (await (await initialSession).json()).account?.username,
    username,
  );
  await page.waitForFunction(
    () =>
      document.querySelector(".reader-dialog .pdf-pages canvas")?.width > 0 &&
      !document.querySelector(".reader-dialog .pdf-loading"),
  );
  assert.match(
    await page.locator(".reader-dialog .pdf-pages").innerText(),
    username === "alice_demo" ? /ALICE_ONLY_SYNTHETIC/ : /BOB_ONLY_SYNTHETIC/,
  );
  await suppressTabEvents(page);
  const input = page.getByLabel("跳转页码", { exact: true });
  await input.fill("7");
  await input.focus();
  await input.evaluate((element) => {
    window.__pendingOriginalInput = element;
    window.__pendingOriginalCanvas = document.querySelector(
      ".reader-dialog .pdf-pages canvas",
    );
    window.__pendingOriginalUrl = location.href;
  });
  assert.equal(await input.inputValue(), "7");
  return { context, page };
}
async function sameMountedPdf(page, { focused = false } = {}) {
  assert.deepEqual(
    await page.evaluate(() => {
      const input = window.__pendingOriginalInput,
        canvas = window.__pendingOriginalCanvas;
      return {
        inputConnected: input?.isConnected === true,
        sameInput:
          document.querySelector(
            '.reader-dialog .pdf-jump input[aria-label="跳转页码"]',
          ) === input,
        canvasConnected: canvas?.isConnected === true,
        sameCanvas:
          document.querySelector(".reader-dialog .pdf-pages canvas") === canvas,
        unsubmittedInput: input?.value,
        unchangedUrl: location.href === window.__pendingOriginalUrl,
      };
    }),
    {
      inputConnected: true,
      sameInput: true,
      canvasConnected: true,
      sameCanvas: true,
      unsubmittedInput: "7",
      unchangedUrl: true,
    },
    "A same-account check must preserve the mounted PDF and unsubmitted input",
  );
  if (focused)
    await page.waitForFunction(
      () => document.activeElement === window.__pendingOriginalInput,
    );
}
async function switchToBob(context) {
  const other = await context.newPage();
  await other.goto(origin + "/");
  await other.locator(".account-topbar").waitFor();
  await other
    .locator(".account-topbar")
    .getByRole("button", { name: "退出", exact: true })
    .click();
  await other
    .getByRole("button", { name: "进入工作台", exact: true })
    .waitFor();
  await login(other, "bob_demo");
  const account = await backendAccount(context, "bob_demo");
  await other.close();
  return account;
}
async function trigger(page, event, advance = true) {
  await page.evaluate(
    ({ name, advance }) => {
      // Advance only the browser wall clock: exercise the real throttle without
      // waiting a minute or changing Worker authentication/expiry clocks.
      window.__sessionClockReal ??= Date.now.bind(Date);
      window.__sessionClockOffset =
        (window.__sessionClockOffset || 0) + (advance ? 60_001 : 0);
      Date.now = () =>
        window.__sessionClockReal() + window.__sessionClockOffset;
      // No bringToFront or OS foreground change: model the visible-tab event in
      // headless Chromium, where another page can otherwise make this tab hidden.
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      window.__allowSessionProbe = true;
      if (name === "pageshow")
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
      else if (name === "focus") window.dispatchEvent(new Event("focus"));
      else document.dispatchEvent(new Event("visibilitychange"));
      window.__allowSessionProbe = false;
    },
    { name: event, advance },
  );
}
async function concealed(page) {
  await page.waitForFunction(
    (selectors) => {
      const elements = [...document.querySelectorAll(selectors)];
      return (
        elements.length > 0 &&
        elements.every((element) => {
          const style = getComputedStyle(element);
          return (
            style.visibility === "hidden" ||
            style.display === "none" ||
            element.getClientRects().length === 0
          );
        })
      );
    },
    privateSelectors,
    { timeout: 1500 },
  );
  for (const element of await page.locator(privateSelectors).all())
    assert.equal(await element.isVisible(), false);
  for (const text of [
    await page.locator("body").innerText(),
    await page.locator("body").ariaSnapshot(),
  ]) {
    assert.doesNotMatch(text, /ALICE_ONLY_SYNTHETIC|BOB_ONLY_SYNTHETIC/);
    assert.doesNotMatch(text, /alice_demo|bob_demo/);
  }
}
async function cleared(page) {
  const alert = page.locator(".session-unconfirmed[role=alert]");
  await alert.getByText("无法确认当前账号", { exact: true }).waitFor();
  await alert
    .getByRole("button", { name: "重新检查会话", exact: true })
    .waitFor();
  await alert.getByRole("link", { name: "重新登录", exact: true }).waitFor();
  assert.equal(
    await page.locator("html[data-workbench-revalidating]").count(),
    1,
  );
  await concealed(page);
}
async function recovered(
  page,
  context,
  username,
  { silent = false, alreadyEnded = false } = {},
) {
  // Capture actual HTTP identity before delivery: a trusted change navigates
  // immediately and Chrome can evict its response body during that navigation.
  const verified = alreadyEnded ? null : await heldAuth(page);
  try {
    if (verified) {
      if (silent) await trigger(page, "focus");
      else
        await page
          .getByRole("button", { name: "重新检查会话", exact: true })
          .click();
      await verified.arrival;
      verified.release();
      assert.deepEqual(await verified.finish(), {
        status: 200,
        account: username,
      });
    }
  } finally {
    await verified?.close();
  }
  if (username === "bob_demo") {
    await page.waitForURL((url) => url.pathname === "/auth/login");
    assert.equal(await page.locator(privateSelectors).count(), 0);
    await login(page, "bob_demo");
    const identity = page.waitForResponse(
      (result) =>
        new URL(result.url()).pathname === "/auth/me" &&
        result.status() === 200,
    );
    await page.goto(origin + taskPath);
    assert.equal((await (await identity).json()).account?.username, "bob_demo");
  }
  await page.waitForFunction(
    () => !document.documentElement.hasAttribute("data-workbench-revalidating"),
  );
  if (username === "alice_demo") {
    await sameMountedPdf(page, { focused: true });
    assert.equal(await page.locator(".reader-dialog").isVisible(), true);
    assert.match(
      await page.locator(".pdf-pages").innerText(),
      /ALICE_ONLY_SYNTHETIC/,
    );
  } else {
    await page.locator(".task-rich-body").waitFor();
    assert.match(
      await page.locator(".task-rich-body").innerText(),
      username === "bob_demo" ? /BOB_ONLY_SYNTHETIC/ : /ALICE_ONLY_SYNTHETIC/,
    );
  }
  await page.waitForFunction(
    (name) => document.querySelector(".account-name")?.textContent === name,
    username,
  );
  assert.equal(await page.locator(".session-unconfirmed").count(), 0);
  if (username === "bob_demo")
    assert.doesNotMatch(
      await page.locator("body").textContent(),
      /ALICE_ONLY_SYNTHETIC|alice_demo/,
    );
  await backendAccount(context, username);
}
async function check(name, run, id) {
  if (
    onlyCase &&
    (onlyCase === "remaining"
      ? ![
          "bfcache",
          "focus-stability",
          "initial-cached",
          "timeout",
          "logout",
          "maintenance",
        ].includes(id)
      : onlyCase === "shell-tail"
        ? !["timeout", "logout", "maintenance"].includes(id)
        : onlyCase !== id)
  )
    return;
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function heldAuth(page, milliseconds) {
  let release,
    entered,
    completed,
    timer,
    result,
    error,
    started = false;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    arrival = new Promise((resolve) => {
      entered = resolve;
    }),
    done = new Promise((resolve) => {
      completed = resolve;
    });
  const handler = async (route) => {
    if (started) return route.continue();
    started = true;
    entered(Date.now());
    if (milliseconds) timer = setTimeout(release, milliseconds);
    try {
      // The real Worker/D1 authenticates first; only delivery to this tab is
      // held, so this is a transport delay rather than a mocked identity.
      const response = await route.fetch(),
        body = await response.json();
      result = { status: response.status(), account: body.account?.username };
      await gate;
      if (route.request().failure()) {
        result.aborted = true;
        return;
      }
      await route.fulfill({ response });
    } catch (caught) {
      error = caught;
    } finally {
      completed();
    }
  };
  await page.route("**/auth/me", handler);
  const bounded = async (promise, milliseconds, message) => {
    let timeout;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error(message)), milliseconds);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };
  return {
    get arrival() {
      return bounded(arrival, 5000, "Auth validation did not issue a request");
    },
    release() {
      clearTimeout(timer);
      release();
    },
    async finish() {
      assert.ok(started, "Auth validation did not issue a request");
      try {
        await bounded(done, 25000, "Held auth response did not finish");
      } finally {
        await page.unroute("**/auth/me", handler);
      }
      if (error) throw error;
      return result;
    },
    async close() {
      clearTimeout(timer);
      release();
      try {
        if (started)
          await bounded(done, 25000, "Held auth cleanup did not finish");
      } finally {
        await page.unroute("**/auth/me", handler);
      }
      if (error) throw error;
    },
  };
}
async function silentPending(page) {
  assert.equal(await page.locator("#workbench-session-validation").count(), 0);
  assert.equal(
    await page.locator("html[data-workbench-revalidating]").count(),
    0,
  );
  assert.equal(
    await page.locator("html[data-workbench-session-hidden]").count(),
    0,
  );
  assert.equal(await page.locator(".reader-dialog").isVisible(), true);
  await sameMountedPdf(page, { focused: true });
}

async function sameMountedAnswer(page, { focused = false } = {}) {
  assert.deepEqual(
    await page.evaluate(() => {
      const input = window.__originalAnswer;
      return {
        connected: input?.isConnected === true,
        sameInput: document.getElementById(input.id) === input,
        value: input?.value,
        sameOwner:
          document.querySelector("[data-session-owner]")?.dataset
            .sessionOwner === window.__originalAnswerOwner,
        unchangedUrl: location.href === window.__originalAnswerUrl,
      };
    }),
    {
      connected: true,
      sameInput: true,
      value: "SYNTHETIC_UNSAVED_ACCOUNT_ANSWER",
      sameOwner: true,
      unchangedUrl: true,
    },
    "Unknown identity must keep the draft mounted and bound to its original owner",
  );
  if (focused) {
    await page.waitForFunction(
      () => document.activeElement === window.__originalAnswer,
    );
    assert.deepEqual(
      await page.evaluate(() => {
        const input = window.__originalAnswer;
        return {
          start: input.selectionStart,
          end: input.selectionEnd,
          direction: input.selectionDirection,
        };
      }),
      { start: 2, end: 9, direction: "forward" },
    );
  }
}

async function blockedWrites(page) {
  const results = await page.evaluate(async () => {
    // Both fetch overloads must stop before the network, including the model
    // route. These probes contain no session data and cannot invoke a model.
    const probes = [
      () =>
        fetch("/api/local/v2/learning/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
      () =>
        fetch(
          new Request(new URL("/api/local/v2/learning/grade", location.href), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          }),
        ),
    ];
    const results = [];
    for (const probe of probes) {
      try {
        const response = await probe();
        results.push({ rejected: false, status: response.status });
      } catch (error) {
        results.push({ rejected: true, message: error.message });
      }
    }
    return results;
  });
  assert.equal(results.length, 2);
  for (const result of results) {
    assert.equal(result.rejected, true);
    assert.match(result.message, /确认当前账号/);
  }
}

try {
  await ready();
  credentials = JSON.parse(
    fs.readFileSync(path.join(state, "credentials.json"), "utf8"),
  );
  secrets.push(...Object.values(credentials));
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      (process.platform === "linux" ? "/usr/bin/chromium" : undefined),
    args: ["--no-sandbox"],
  });
  await check(
    "375px 初次身份与资料加载共用连续同一界面：任一 GET 先完成都无私有内容闪现或第二加载屏",
    async () => {
      for (const first of ["auth", "data"]) {
        const context = await browser.newContext({
            viewport: { width: 375, height: 812 },
            hasTouch: true,
            isMobile: true,
          }),
          page = await context.newPage();
        page.setDefaultTimeout(20000);
        page.on("pageerror", (error) => pageErrors.push(safe(error.message)));
        let auth, releaseData, enteredData, finishedData;
        const dataGate = new Promise((resolve) => {
            releaseData = resolve;
          }),
          dataArrival = new Promise((resolve) => {
            enteredData = resolve;
          }),
          dataDone = new Promise((resolve) => {
            finishedData = resolve;
          });
        let dataError,
          dataStarted = false;
        const dataHandler = async (route) => {
          dataStarted = true;
          try {
            const response = await route.fetch(),
              body = await response.json();
            assert.equal(response.status(), 200);
            assert.equal(body.account?.username, "alice_demo");
            enteredData();
            await dataGate;
            await route.fulfill({ response });
          } catch (error) {
            dataError = error;
            enteredData();
          } finally {
            finishedData();
          }
        };
        try {
          await login(page, "alice_demo");
          // This is the cold-start privacy negative; the warm-cache fast path
          // is tested separately after both identity checks succeed.
          await page.evaluate(() => localStorage.clear());
          auth = await heldAuth(page);
          await page.route("**/api/local/data", dataHandler);
          await page.goto(origin + "/courses?course=MATH");
          await Promise.all([auth.arrival, dataArrival]);
          if (dataError) throw dataError;
          const screen = page.locator("#workbench-session-validation"),
            quote = screen.locator(".loading-quote-text.visible");
          await screen.getByText("正在加载", { exact: true }).waitFor();
          await quote.waitFor();
          const bounds = await screen.boundingBox();
          assert.deepEqual(bounds, { x: 0, y: 0, width: 375, height: 812 });
          await page.evaluate(() => {
            window.__initialLoadingScreen = document.getElementById(
              "workbench-session-validation",
            );
            window.__initialLoadingQuote =
              window.__initialLoadingScreen.querySelector(
                ".loading-quote-text",
              );
            window.__initialLoadingQuoteText =
              window.__initialLoadingQuote.textContent;
            window.__initialLoadingRemoved = false;
            window.__initialLoadingObserver = new MutationObserver(() => {
              if (!window.__initialLoadingScreen.isConnected)
                window.__initialLoadingRemoved = true;
            });
            window.__initialLoadingObserver.observe(document.body, {
              childList: true,
              subtree: true,
            });
          });
          const continuous = async () => {
            assert.deepEqual(
              await page.evaluate(() => ({
                sameScreen:
                  window.__initialLoadingScreen ===
                  document.getElementById("workbench-session-validation"),
                sameQuote:
                  window.__initialLoadingQuote ===
                  document.querySelector(
                    "#workbench-session-validation .loading-quote-text",
                  ),
                sameQuoteText:
                  window.__initialLoadingQuoteText ===
                  window.__initialLoadingQuote.textContent,
                removed: window.__initialLoadingRemoved,
                screens: document.querySelectorAll(
                  "[data-workbench-loading-screen]",
                ).length,
                quotes: document.querySelectorAll(".loading-quote-container")
                  .length,
              })),
              {
                sameScreen: true,
                sameQuote: true,
                sameQuoteText: true,
                removed: false,
                screens: 1,
                quotes: 1,
              },
              "The loading screen must persist across the identity/data boundary",
            );
            for (const privateNode of await page
              .locator(privateSelectors)
              .all())
              assert.equal(await privateNode.isVisible(), false);
            assert.doesNotMatch(
              await page.locator("body").ariaSnapshot(),
              /alice_demo|ALICE_ONLY_SYNTHETIC/,
            );
          };
          await continuous();
          await page.screenshot({
            path: path.join(
              evidence,
              `initial-loading-${first}-both-pending.png`,
            ),
          });
          if (first === "auth") {
            auth.release();
            assert.deepEqual(await auth.finish(), {
              status: 200,
              account: "alice_demo",
            });
            await page.waitForFunction(
              () =>
                !document.documentElement.hasAttribute(
                  "data-workbench-revalidating",
                ),
            );
          } else {
            releaseData();
            await dataDone;
            if (dataError) throw dataError;
            await page.waitForFunction(
              () =>
                document.querySelector("[data-session-owner]")?.dataset
                  .sessionOwner,
            );
            assert.equal(
              await page.locator("html[data-workbench-revalidating]").count(),
              1,
            );
          }
          await continuous();
          assert.deepEqual(await screen.boundingBox(), bounds);
          await page.screenshot({
            path: path.join(
              evidence,
              `initial-loading-${first}-one-pending.png`,
            ),
          });
          await page.evaluate(() =>
            window.__initialLoadingObserver.disconnect(),
          );
          if (first === "auth") {
            releaseData();
            await dataDone;
            if (dataError) throw dataError;
          } else {
            auth.release();
            assert.deepEqual(await auth.finish(), {
              status: 200,
              account: "alice_demo",
            });
          }
          // The account name is intentionally hidden by the existing 375px
          // topbar layout; final readiness comes from the visible course view.
          await page.locator(".account-name").waitFor({ state: "attached" });
          assert.equal(
            await page.locator(".account-name").textContent(),
            "alice_demo",
          );
          await page.waitForFunction(
            () => !document.getElementById("workbench-session-validation"),
          );
          assert.equal(await page.locator("#course-library").isVisible(), true);
          cases.push({
            viewport: "375px touch/mobile",
            firstResponse: first,
            actualWorkerAccount: "alice_demo",
            continuousLoadingScreen: true,
            continuousQuoteAndNode: true,
            loadingScreensBetweenResponses: 1,
            visibleOrAccessiblePrivateNodesBeforeBothComplete: 0,
          });
        } finally {
          releaseData();
          if (auth) await auth.close();
          if (dataStarted) await dataDone;
          await page.unroute("**/api/local/data", dataHandler);
          await context.close();
        }
      }
    },
    "initial-loading",
  );
  await check(
    "首屏缓存先于身份与完整数据响应显示并保持只读",
    async () => {
      const { context, page } = await aliceTab();
      let releaseData;
      const dataGate = new Promise((resolve) => {
        releaseData = resolve;
      });
      let auth;
      try {
        await page.waitForFunction(() =>
          Object.keys(localStorage).some((key) =>
            key.endsWith(":tasks:workspace"),
          ),
        );
        auth = await heldAuth(page);
        const dataStarted = page.waitForRequest(
          (request) => new URL(request.url()).pathname === "/api/local/data",
        );
        const accessStarted = page.waitForRequest(
          (request) => new URL(request.url()).pathname === "/api/local/v2/me",
        );
        await page.route("**/api/local/data", async (route) => {
          await dataGate;
          await route.continue();
        });
        await page.goto(origin + "/");
        await Promise.all([auth.arrival, dataStarted, accessStarted]);
        const today = page.locator(".today-workspace");
        await today.waitFor({ state: "visible" });
        assert.equal(
          await page.locator("#workbench-session-validation").count(),
          0,
        );
        assert.equal(
          await page.locator(".paper-workbench").getAttribute("inert"),
          "",
        );
        auth.release();
        assert.equal((await auth.finish()).account, "alice_demo");
        releaseData();
        await page.waitForFunction(
          () =>
            !document.querySelector(".paper-workbench")?.hasAttribute("inert"),
        );
      } finally {
        releaseData();
        if (auth) await auth.close();
        await context.close();
      }
    },
    "initial-cached",
  );
  for (const event of ["focus", "visibilitychange"])
    await check(
      "BroadcastChannel unavailable: " +
        event +
        " 的 auth/me 503 保留旧 Alice DOM，一次重试后停止；可信切号才销毁并登录 Bob",
      async () => {
        const { context, page } = await aliceTab();
        let hits = 0;
        const fault = async (route) => {
          hits++;
          await route.fulfill({
            status: 503,
            json: { error: "Synthetic session verification unavailable" },
          });
        };
        try {
          await page.route("**/auth/me", fault);
          const current = await switchToBob(context);
          // Prove the scenario contains actual stale private data before the
          // explicit revalidation, rather than passing after an earlier clear.
          assert.match(
            await page.locator(".task-rich-body").innerText(),
            /ALICE_ONLY_SYNTHETIC/,
          );
          await page.locator(".task-rich-body").evaluate((element) => {
            window.__retainedTask = element;
          });
          const prior = hits,
            responsePromise = page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname === "/auth/me" &&
                response.request().method() === "GET" &&
                response.status() === 503,
            );
          await trigger(page, event);
          const response = await responsePromise;
          assert.equal(response.status(), 503);
          assert.ok(
            hits > prior,
            "The triggered auth validation must hit the fault",
          );
          await page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/auth/me" &&
              response.status() === 503,
          );
          await page.waitForTimeout(1200);
          assert.equal(
            hits,
            prior + 2,
            "The focus check gets exactly one automatic retry",
          );
          assert.equal(
            await page.locator("#workbench-session-validation").count(),
            0,
          );
          assert.equal(await page.locator(".task-rich-body").isVisible(), true);
          assert.equal(
            await page.evaluate(
              () =>
                window.__retainedTask ===
                  document.querySelector(".task-rich-body") &&
                window.__retainedTask.isConnected,
            ),
            true,
          );
          assert.equal(
            await page
              .locator(
                "html[data-workbench-revalidating],html[data-workbench-session-hidden]",
              )
              .count(),
            0,
          );
          await page.unroute("**/auth/me", fault);
          await recovered(page, context, "bob_demo", { silent: true });
          cases.push({
            trigger: event,
            broadcastChannel: false,
            fault: "page.route injected HTTP 503",
            sharedCookieAccount: current,
            authFailureStatus: 503,
            retainedPriorAccountDomWhileUnavailable: true,
            automaticRetryCount: 1,
            recoveredAccount: "bob_demo",
            previousAccountRestored: false,
          });
        } finally {
          await context.close();
        }
      },
    );
  await check(
    "BroadcastChannel unavailable: 网络失败仅静默重试一次，保留同一 PDF 输入、canvas 与焦点",
    async () => {
      const { context, page } = await alicePdfTab();
      let hits = 0;
      const fault = async (route) => {
        hits++;
        await route.abort("failed");
      };
      try {
        await page.route("**/auth/me", fault);
        const failurePromise = page.waitForEvent(
          "requestfailed",
          (request) => new URL(request.url()).pathname === "/auth/me",
        );
        await trigger(page, "focus");
        await failurePromise;
        assert.ok(hits > 0);
        await page.waitForEvent(
          "requestfailed",
          (request) => new URL(request.url()).pathname === "/auth/me",
        );
        await page.waitForTimeout(1200);
        assert.equal(hits, 2);
        await silentPending(page);
        // Account-mode logout remains reachable while hidden. Missing CSRF
        // reaches the actual Worker and gets 403, preserving this login.
        const logoutStatus = await page.evaluate(async () => {
          const response = await fetch("/auth/logout", { method: "POST" });
          return response.status;
        });
        assert.equal(logoutStatus, 403);
        await backendAccount(context, "alice_demo");
        await page.unroute("**/auth/me", fault);
        await recovered(page, context, "alice_demo", { silent: true });
        cases.push({
          trigger: "focus",
          broadcastChannel: false,
          fault: "page.route injected network abort",
          privatePortalRemainedVisible: true,
          automaticRetryCount: 1,
          recoveredAccount: "alice_demo",
          priorConfirmedIdentityRetainedWithoutAcceptingNewIdentity: true,
          sameMountedInputAndCanvas: true,
          retainedUnsubmittedInput: "7",
          logoutWithoutCsrfReachedAccountWorkerStatus: 403,
        });
      } finally {
        await context.close();
      }
    },
  );
  await check(
    "可信会话失效后挂起登录导航：注册用户任务 POST 迟到 503 不能回填已清空私有数据或解除遮盖",
    async () => {
      const worker = await startNativeFixture({
          usernames: ["provest"],
          ownerUsername: "provest",
        }),
        context = await browser.newContext({
          viewport: { width: 1280, height: 900 },
        });
      assert.notEqual(new URL(worker.url).port, "5173");
      await context.addInitScript(() => {
        globalThis.BroadcastChannel = undefined;
      });
      const page = await context.newPage(),
        unsafe = [],
        deferred = () => {
          let resolve;
          const promise = new Promise((done) => {
            resolve = done;
          });
          return { promise, resolve };
        },
        postGate = deferred(),
        postArrival = deferred(),
        postDone = deferred(),
        postOutcome = deferred(),
        navigationGate = deferred(),
        navigationArrival = deferred(),
        navigationDone = deferred();
      let postError,
        navigationError,
        postSourceReady = false,
        navigationCancelled = false,
        complete = false,
        cleaning = false;
      const bounded = async (promise, message) => {
        let timer;
        try {
          return await Promise.race([
            promise,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(message)), 5000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      const taskRoute = /\/api\/local\/v2\/tasks\/save$/,
        heldPost = async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          try {
            // The write really reaches disposable D1. Only its returned result
            // is held, then changed to 503 to enter the old callback's catch.
            const input = route.request().postDataJSON(),
              response = await route.fetch();
            assert.equal(response.status(), 200);
            const result = await response.json();
            assert.equal(result.saved, true);
            assert.equal(result.operationId, input.opId);
            assert.equal(taskRouteId(result.task), input.pageId);
            assert.equal(result.task.completed, input.patch.completed);
            assert.ok(result.task.version);
            assert.ok(result.task.savedAt);
            postSourceReady = true;
            postArrival.resolve({
              path: new URL(route.request().url()).pathname,
              status: response.status(),
              saved: result.saved,
              matchingOperation: result.operationId === input.opId,
            });
            await postGate.promise;
            await route.fulfill({
              status: 503,
              json: { error: "Synthetic late task response unavailable" },
            });
          } catch (error) {
            if (!cleaning)
              postError = {
                error,
                phase: postSourceReady ? "delivery" : "source",
              };
            postArrival.resolve({ error: true });
          } finally {
            postDone.resolve();
          }
        },
        heldNavigation = async (route) => {
          if (!route.request().isNavigationRequest()) return route.continue();
          navigationArrival.resolve();
          try {
            await navigationGate.promise;
            await route.continue();
          } catch (error) {
            if (!cleaning) navigationError = error;
          } finally {
            navigationDone.resolve();
          }
        },
        expired = (route) =>
          route.fulfill({
            status: 401,
            json: { error: "Synthetic trusted session expiry" },
          });
      secrets.push(worker.users.provest.password);
      page.setDefaultTimeout(20000);
      page.on("pageerror", (error) => pageErrors.push(safe(error.message)));
      try {
        await worker.login(page, "provest");
        const taskData = await context.request.get(
          worker.url + "/api/local/data",
        );
        assert.equal(taskData.status(), 200);
        const taskToday = (await taskData.json()).today;
        const created = await worker.api(context, "/api/local/v2/tasks/save", {
          opId: crypto.randomUUID(),
          kind: "create",
          patch: {
            title: "第5天合成截止任务",
            due: taskToday,
          },
        });
        assert.equal(created.status(), 200);
        await page.goto(worker.url + "/");
        await page.waitForFunction(
          () =>
            !document.documentElement.hasAttribute(
              "data-workbench-revalidating",
            ) &&
            !!document.querySelector("[data-session-owner]")?.dataset
              .sessionOwner,
        );
        const auth = await context.request.get(worker.url + "/auth/me"),
          account = (await auth.json()).account;
        assert.equal(auth.status(), 200);
        assert.equal(account?.role, "user");
        await page
          .getByRole("checkbox", {
            name: "完成任务：第5天合成截止任务",
            exact: true,
          })
          .first()
          .waitFor();
        assert.match(
          await page.locator("body").innerText(),
          /第5天合成截止任务/,
        );
        const checkbox = page
          .getByRole("checkbox", {
            name: "完成任务：第5天合成截止任务",
            exact: true,
          })
          .first();
        await checkbox.waitFor();
        await suppressTabEvents(page);
        await page.evaluate(() => {
          window.__sessionExitDocument = document;
        });
        page.on("request", (request) => {
          const pathname = new URL(request.url()).pathname;
          if (
            pathname.startsWith("/api/local/") &&
            !["GET", "HEAD", "OPTIONS"].includes(request.method())
          )
            unsafe.push({ path: pathname, method: request.method() });
        });
        page.on("requestfailed", (request) => {
          const pathname = new URL(request.url()).pathname;
          if (taskRoute.test(pathname) && request.method() === "POST")
            postOutcome.resolve({
              kind: "cancelled",
              reason: request.failure()?.errorText,
            });
          if (pathname === "/auth/login" && request.isNavigationRequest())
            navigationCancelled = true;
        });
        page.on("response", (response) => {
          if (
            taskRoute.test(new URL(response.url()).pathname) &&
            response.status() === 503
          )
            postOutcome.resolve({ kind: "response", status: 503 });
        });
        const cdp = await context.newCDPSession(page),
          frameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
        let executionContextId;
        cdp.on("Runtime.executionContextCreated", ({ context }) => {
          if (context.auxData?.isDefault && context.auxData.frameId === frameId)
            executionContextId = context.id;
        });
        await cdp.send("Runtime.enable");
        assert.ok(
          executionContextId,
          "Capture the old document's execution context before navigation",
        );
        const oldEvaluate = async (expression) => {
          const result = await bounded(
            cdp.send("Runtime.evaluate", {
              expression,
              contextId: executionContextId,
              returnByValue: true,
              awaitPromise: true,
            }),
            "Old document CDP probe exceeded its bound",
          );
          assert.ok(
            !result.exceptionDetails,
            "Old document context cannot be inspected; this run does not prove the callback scenario",
          );
          return result.result.value;
        };
        const probe = () =>
          oldEvaluate(`(() => ({
          sameOldDocument: window.__sessionExitDocument === document,
          privateTaskAndCourseNodes: document.querySelectorAll('.task-row,.calendar-task-row,.course-card').length,
          previousOwnerNodes: [...document.querySelectorAll('[data-session-owner]')].filter(node => node.dataset.sessionOwner === ${JSON.stringify(account.id)}).length,
          identityGate: document.documentElement.hasAttribute('data-workbench-revalidating'),
          visiblePrivateNodes: [...document.querySelectorAll(${JSON.stringify(privateSelectors)})].filter(node => getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).display !== 'none' && node.getClientRects().length > 0).length,
          privateMarkerInDom: /第5天合成截止任务|Synthetic calculus/.test(document.body.textContent),
          privateReentries: window.__latePrivateReentries?.length || 0
        }))()`);
        await page.route(taskRoute, heldPost);
        await checkbox.click();
        const original = await bounded(
          postArrival.promise,
          "The real task POST never reached the isolated Worker",
        );
        if (postError) throw postError.error;
        assert.equal(original.status, 200);
        assert.equal(original.saved, true);
        assert.equal(original.matchingOperation, true);
        assert.equal(original.path, "/api/local/v2/tasks/save");
        assert.deepEqual(unsafe, [{ path: original.path, method: "POST" }]);
        await page.route("**/auth/login", heldNavigation);
        await page.route("**/auth/me", expired);
        await trigger(page, "focus");
        await bounded(
          navigationArrival.promise,
          "Trusted 401 did not start login document navigation",
        );
        // RAF can stop during a pending document navigation. Keep this exact
        // old document inspectable and use a bounded timer to observe updates.
        const trace = {
          role: "synthetic registered user",
          originalTaskHttpPath: original.path,
          actualIsolatedWorkerWriteStatus: original.status,
          actualIsolatedWorkerSaved: original.saved,
          matchedTaskOperationReceipt: original.matchingOperation,
          authFault: "page.route injected trusted HTTP 401",
          navigationFault:
            "login document held then Page.stopLoading before commit",
          requestedLateTaskFaultStatus: 503,
        };
        cases.push(trace);
        await bounded(
          cdp.send("Page.stopLoading"),
          "Stopping held login navigation exceeded its bound",
        );
        await page.waitForTimeout(100);
        trace.beforeLateResponse = await probe();
        await oldEvaluate(`(() => {
          window.__latePrivateReentries = [];
          const observe = () => {
            if (
              document.querySelector(".task-row,.calendar-task-row,.course-card") ||
              /第5天合成截止任务|Synthetic calculus/.test(
                document.body.textContent,
              )
            )
              window.__latePrivateReentries.push("old private data rendered");
          };
          window.__latePrivateObserver = new MutationObserver(observe);
          window.__latePrivateObserver.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
          });
          return true;
        })()`);
        postGate.resolve();
        trace.taskOutcome = await bounded(
          postOutcome.promise,
          "Original task request was neither delivered nor cancelled",
        );
        await bounded(postDone.promise, "Held task response did not finish");
        if (postError) {
          if (
            trace.taskOutcome.kind !== "cancelled" ||
            postError.phase !== "delivery"
          )
            throw postError.error;
          trace.deliveryAfterCancellationError = safe(postError.error.message);
        }
        await page.waitForTimeout(200);
        trace.afterLateResponse = await probe();
        assert.equal(
          trace.afterLateResponse.identityGate,
          true,
          "The identity gate must remain until the login document replaces this document",
        );
        assert.equal(trace.beforeLateResponse.privateTaskAndCourseNodes, 0);
        assert.equal(
          trace.afterLateResponse.privateReentries,
          0,
          "A late failed task callback must not render the exited account's data",
        );
        assert.equal(trace.afterLateResponse.privateTaskAndCourseNodes, 0);
        assert.equal(trace.afterLateResponse.previousOwnerNodes, 0);
        assert.equal(trace.afterLateResponse.visiblePrivateNodes, 0);
        assert.equal(trace.afterLateResponse.privateMarkerInDom, false);
        assert.equal(trace.afterLateResponse.sameOldDocument, true);
        const accessibility = await bounded(
          cdp.send("Accessibility.getFullAXTree"),
          "Old document accessibility probe exceeded its bound",
        );
        assert.doesNotMatch(
          accessibility.nodes
            .filter((node) => !node.ignored)
            .map((node) => node.name?.value || "")
            .join("\n"),
          /第5天合成截止任务|Synthetic calculus/,
        );
        assert.deepEqual(unsafe, [{ path: original.path, method: "POST" }]);
        await page.unroute("**/auth/me", expired);
        navigationGate.resolve();
        await bounded(
          navigationDone.promise,
          "Login navigation did not resume",
        );
        trace.loginNavigationCancelled = navigationCancelled;
        if (navigationError) {
          if (!navigationCancelled) throw navigationError;
          trace.stoppedNavigationDeliveryError = safe(navigationError.message);
        }
        await page.unroute("**/auth/login", heldNavigation);
        await page.goto(worker.url + "/auth/login");
        await page
          .getByRole("button", { name: "进入工作台", exact: true })
          .waitFor();
        assert.equal(
          await page.evaluate(() => typeof window.__sessionExitDocument),
          "undefined",
        );
        Object.assign(trace, {
          latePrivateReentries: 0,
          previousOwnerPrivateDataNodes: 0,
          identityGateRetainedUntilNewDocument: true,
          additionalUnsafeOrModelRequests: 0,
          realLoginDocumentRecovered: true,
        });
        complete = true;
      } finally {
        cleaning = true;
        postGate.resolve();
        navigationGate.resolve();
        try {
          await context.close();
        } finally {
          await worker.close({ failed: !complete });
        }
      }
    },
    "late-task",
  );
  await check(
    "注册用户读取身份不匹配后 503 保留作答与选区，未知会话期间阻止两个fetch重载和批改POST，恢复不自动重放",
    async () => {
      const worker = await startNativeFixture({
          usernames: ["provest"],
          ownerUsername: "provest",
        }),
        context = await browser.newContext({
          viewport: { width: 1280, height: 900 },
        }),
        page = await context.newPage();
      const unsafe = [];
      let complete = false;
      page.on("pageerror", (error) => pageErrors.push(safe(error.message)));
      try {
        const session = await worker.login(page, "provest"),
          source = await worker.seedLearning(context);
        const openedResponse = page
          .waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                "/api/local/v2/learning/open" &&
              response.request().method() === "POST",
          )
          .then((response) => response.json());
        const panel = await worker.openLearning(page, source);
        const initialSession = (await openedResponse).session;
        await suppressTabEvents(page);
        const answer = panel.getByLabel("第 1 题作答", { exact: true });
        const fault = (route) =>
          route.fulfill({
            status: 503,
            json: { error: "Synthetic session verification unavailable" },
          });
        await page.route("**/auth/me", fault);
        await page.evaluate(() => {
          const generate = crypto.randomUUID.bind(crypto);
          window.__queuedOperationIds = [];
          crypto.randomUUID = () => {
            const id = generate();
            window.__queuedOperationIds.push(id);
            return id;
          };
        });
        page.on("request", (request) => {
          const pathname = new URL(request.url()).pathname;
          if (
            pathname.startsWith("/api/local/") &&
            !["GET", "HEAD", "OPTIONS"].includes(request.method())
          )
            unsafe.push({ path: pathname, method: request.method() });
        });
        // Freeze the autosave debounce before invalidating identity. No real
        // answer or model write is allowed to escape the gate in this case.
        const debounceClock = new Date();
        await page.clock.install({ time: debounceClock });
        await page.clock.pauseAt(new Date(debounceClock.getTime() + 1000));
        await answer.fill("SYNTHETIC_UNSAVED_ACCOUNT_ANSWER");
        await answer.focus();
        await answer.evaluate((input, owner) => {
          input.setSelectionRange(2, 9, "forward");
          window.__originalAnswer = input;
          window.__originalAnswerOwner = owner;
          window.__originalAnswerUrl = location.href;
        }, session.account.id);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("workbench-private-read-mismatch")),
        );
        await cleared(page);
        await sameMountedAnswer(page);
        assert.equal(await answer.isVisible(), false);
        await page.clock.runFor(1000);
        await blockedWrites(page);
        assert.deepEqual(unsafe, []);
        for (const control of [
          page.getByRole("button", { name: "重新检查会话", exact: true }),
          page.getByRole("link", { name: "重新登录", exact: true }),
        ]) {
          await control.focus();
          for (let i = 0; i < 2; i++)
            await page.evaluate(
              (accountId) =>
                window.dispatchEvent(
                  new CustomEvent("workbench-private-write", {
                    detail: { accountId, prefixes: ["tasks:"] },
                  }),
                ),
              session.account.id,
            );
          await page.clock.runFor(1000);
          assert.equal(
            await control.evaluate(
              (element) => document.activeElement === element,
            ),
            true,
            "read-model refreshes must retain recovery control focus",
          );
        }
        await page.unroute("**/auth/me", fault);
        await page.clock.resume();
        const verified = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await page
          .getByRole("button", { name: "重新检查会话", exact: true })
          .click();
        assert.equal(
          (await (await verified).json()).account.id,
          session.account.id,
        );
        await page.waitForFunction(
          () =>
            !document.documentElement.hasAttribute(
              "data-workbench-revalidating",
            ),
        );

        await sameMountedAnswer(page);
        assert.equal(await answer.isVisible(), true);
        assert.deepEqual(
          unsafe,
          [],
          "confirmed identity alone must not replay a blocked queued save",
        );
        const queuedIds = await page.evaluate(
          () => window.__queuedOperationIds,
        );
        assert.equal(
          queuedIds.length,
          1,
          "one blocked autosave retains exactly one original operation id",
        );
        const originalInput = {
          contractVersion: "unnc-stage2-v1",
          operationId: queuedIds[0],
          sessionId: initialSession.sessionId,
          expectedRevision: initialSession.revision,
          questionId: initialSession.source.questions[0].questionId,
          answer: "SYNTHETIC_UNSAVED_ACCOUNT_ANSWER",
          answerKind: "text",
          condition: "unknown",
          draft: true,
        };
        assert.equal(
          await answer.isDisabled(),
          true,
          "pending original operation remains protected",
        );
        await panel
          .getByRole("button", { name: "保存与恢复", exact: true })
          .click();
        const confirmSave = page.getByRole("button", {
          name: "确认上次保存结果",
          exact: true,
        });
        await confirmSave.waitFor();
        const [savedHttp] = await Promise.all([
          page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                "/api/local/v2/learning/answer" &&
              response.request().method() === "POST",
          ),
          confirmSave.click(),
        ]);
        assert.deepEqual(
          savedHttp.request().postDataJSON(),
          originalInput,
          "explicit confirmation must reuse the complete original operation",
        );
        assert.equal(savedHttp.status(), 200);
        const saved = await savedHttp.json();
        assert.equal(saved.receipt.operationId, originalInput.operationId);
        assert.equal(saved.receipt.sessionId, originalInput.sessionId);
        await answer.waitFor({ state: "visible" });
        await page.waitForFunction(() => !window.__originalAnswer.disabled);
        await sameMountedAnswer(page);
        await page.keyboard.press("Escape");
        await answer.focus();
        await sameMountedAnswer(page, { focused: true });
        assert.deepEqual(unsafe, [
          { path: "/api/local/v2/learning/answer", method: "POST" },
        ]);
        // A separate clean editor has no unresolved save. Its focus can return
        // automatically after the identity portal releases without user focus
        // being moved to another visible control.
        await page.route("**/auth/me", fault);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("workbench-private-read-mismatch")),
        );
        await cleared(page);
        await sameMountedAnswer(page);
        await page.unroute("**/auth/me", fault);
        const cleanVerified = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await page
          .getByRole("button", { name: "重新检查会话", exact: true })
          .click();
        assert.equal(
          (await (await cleanVerified).json()).account.id,
          session.account.id,
        );
        await sameMountedAnswer(page, { focused: true });
        assert.deepEqual(unsafe, [
          { path: "/api/local/v2/learning/answer", method: "POST" },
        ]);
        cases.push({
          role: "synthetic registered user",
          faults: ["read identity mismatch, HTTP 503"],
          unsafeRequestsWhileUnconfirmed: 0,
          fetchInitAndRequestOverloadsBlocked: true,
          modelPostBlockedBeforeNetwork: true,
          sameMountedEditor: true,
          originalOwnerBindingRetained: true,
          focusAndSelectionRestored: true,
          recoveryControlsRetainFocusAcrossReadRefresh: true,
          resumedWritesReplayed: false,
          explicitOriginalOperationConfirmationPosts: 1,
          automaticFocusRestoredForCleanEditor: true,
        });
        complete = true;
      } finally {
        await context.close();
        await worker.close({ failed: !complete });
      }
    },
    "mismatch",
  );
  await check(
    "已确认会话从 bfcache 恢复时网络故障不阻挡输入，并静默重试",
    async () => {
      const { context, page } = await alicePdfTab();
      let hits = 0;
      let workspaceReads = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/local/data")
          workspaceReads++;
      });
      const fault = async (route) => {
        hits++;
        await route.fulfill({ status: 503, json: { error: "Unavailable" } });
      };
      try {
        await page.route("**/auth/me", fault);
        const first = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 503,
        );
        await trigger(page, "pageshow");
        await first;
        await silentPending(page);
        const second = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 503,
        );
        await second;
        assert.equal(hits, 2, "The background check retries once");
        assert.equal(
          workspaceReads,
          0,
          "bfcache must not reload the workspace",
        );
        await silentPending(page);
        const input = page.getByLabel("跳转页码", { exact: true });
        await input.fill("8");
        assert.equal(await input.inputValue(), "8");
        await page.unroute("**/auth/me", fault);
        const recovered = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await trigger(page, "focus");
        await recovered;
        assert.equal(await input.inputValue(), "8");
        const restored = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await trigger(page, "pageshow");
        await restored;
        await page.waitForTimeout(200);
        assert.equal(
          workspaceReads,
          0,
          "successful bfcache validation must not reload the workspace",
        );
        cases.push({
          trigger: "pageshow",
          fault: "HTTP 503",
          automaticRetryCount: 1,
          inputRemainedUsable: true,
        });
      } finally {
        await context.close();
      }
    },
    "bfcache",
  );
  await check(
    "已确认会话焦点复核不会重读今日页面",
    async () => {
      const { context, page } = await aliceTab();
      try {
        await page.goto(origin + "/");
        await page.locator(".today-workspace").waitFor();
        await page.waitForTimeout(3000);
        await suppressTabEvents(page);
        const reads = [];
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (
            path === "/api/local/data" ||
            path === "/api/local/tasks/data" ||
            /\/api\/local\/v2\/learning\/(calendar|calendar-provenance|review-plan|task-deadlines|history)$/.test(
              path,
            )
          )
            reads.push(path);
        });
        await page.evaluate(() => {
          window.originalToday = document.querySelector(".today-workspace");
        });
        const verified = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await trigger(page, "focus");
        await verified;
        await page.waitForTimeout(1500);
        assert.deepEqual(reads, []);
        assert.equal(
          await page.evaluate(
            () =>
              document.querySelector(".today-workspace") ===
              window.originalToday,
          ),
          true,
        );
        assert.equal(
          await page
            .getByText("先显示设备保存的任务与课程，正在后台核对最新状态。", {
              exact: true,
            })
            .count(),
          0,
        );
      } finally {
        await context.close();
      }
    },
    "focus-stability",
  );
  await check(
    "60 秒节流静默复核保留 PDF portal 与输入：超时不遮罩，单次新复核确认异号才清空",
    async () => {
      const normal = await alicePdfTab(),
        held = await heldAuth(normal.page);
      let authRequests = 0;
      normal.page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/auth/me") authRequests++;
      });
      try {
        await trigger(normal.page, "focus", false);
        await trigger(normal.page, "visibilitychange", false);
        await normal.page.waitForTimeout(100);
        assert.equal(
          authRequests,
          0,
          "Initial validation starts the 60-second throttle",
        );
        await trigger(normal.page, "focus");
        await held.arrival;
        await silentPending(normal.page);
        held.release();
        assert.deepEqual(await held.finish(), {
          status: 200,
          account: "alice_demo",
        });
        await normal.page.waitForFunction(
          () =>
            !document.documentElement.hasAttribute(
              "data-workbench-revalidating",
            ),
        );
        await trigger(normal.page, "focus", false);
        await trigger(normal.page, "visibilitychange", false);
        await normal.page.waitForTimeout(100);
        assert.equal(
          authRequests,
          1,
          "Repeated focus and visibility checks share one throttle",
        );
        await sameMountedPdf(normal.page, { focused: true });
        assert.equal(
          await normal.page.locator(".reader-dialog").isVisible(),
          true,
        );
      } finally {
        try {
          await held.close();
        } finally {
          await normal.context.close();
        }
      }
      const stale = await alicePdfTab(),
        timeout = await heldAuth(stale.page, 20000);
      try {
        await switchToBob(stale.context);
        await trigger(stale.page, "focus");
        const started = await timeout.arrival;
        await silentPending(stale.page);
        await stale.page.waitForEvent("requestfailed", {
          predicate: (request) =>
            new URL(request.url()).pathname === "/auth/me",
          timeout: 18000,
        });
        const elapsed = Date.now() - started;
        assert.ok(
          elapsed >= 14000 && elapsed < 19000,
          "15-second auth timeout must precede the held 20-second response",
        );
        await silentPending(stale.page);
        // The delayed response is aborted, while the single fresh retry reads
        // the real shared Bob cookie. Only that known identity change clears.
        await stale.page.waitForURL(
          (destination) => destination.pathname === "/auth/login",
        );
        assert.equal(await stale.page.locator(privateSelectors).count(), 0);
        const heldResult = await timeout.finish();
        assert.equal(
          heldResult.aborted,
          true,
          "Timed-out authentication must abort its stale response",
        );
        assert.equal(heldResult.status, 200);
        assert.equal(heldResult.account, "bob_demo");
        await recovered(stale.page, stale.context, "bob_demo", {
          alreadyEnded: true,
        });
        cases.push({
          trigger: "focus",
          fault: "controlled actual HTTP auth/me held for 20000ms",
          privatePortalVisibleDuringSilentPending: true,
          portalConcealedAfterTimeout: false,
          freshRetryConfirmedChangedIdentityAndCleared: true,
          sameAccountRetainedInputAndCanvas: true,
          retainedUnsubmittedInput: "7",
          timeoutElapsedMs: elapsed,
          timeoutAborted: true,
          recoveredAccount: "bob_demo",
          previousAccountRestored: false,
        });
      } finally {
        try {
          await timeout.close();
        } finally {
          await stale.context.close();
        }
      }
    },
    "timeout",
  );
  await check(
    "跨标签退出立即清空旧账号，不等待 60 秒复核",
    async () => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await login(page, "alice_demo");
        await backendAccount(context, "alice_demo");
        let authRequests = 0;
        page.on("request", (request) => {
          if (new URL(request.url()).pathname === "/auth/me") authRequests++;
        });
        const other = await context.newPage();
        await other.goto(origin);
        await other.locator(".account-topbar").waitFor();
        await other
          .locator(".account-topbar")
          .getByRole("button", { name: "退出", exact: true })
          .click();
        await page.waitForURL((url) => url.pathname === "/auth/login");
        assert.equal(await page.locator(privateSelectors).count(), 0);
        assert.equal(
          authRequests,
          0,
          "Broadcast notification must bypass focus throttling",
        );
        cases.push({
          broadcastLogout: true,
          immediatePrivateClear: true,
          focusChecksNeeded: 0,
        });
      } finally {
        await context.close();
      }
    },
    "logout",
  );
  await check(
    "维护 503 显示预计恢复时间并保留 PDF 草稿，恢复后沿用原输入",
    async () => {
      // Use the second synthetic account so the suite stays within each real
      // account's eight-login throttle; this is not a rate-limit test.
      const { context, page } = await alicePdfTab("bob_demo");
      let enabled = true;
      const publicMaintenance = (route) =>
        route.fulfill({
          json: {
            enabled,
            message: "SYNTHETIC_MAINTENANCE_NOTICE",
            retryAfter: 60,
            estimatedRestoreAt: "今晚 22:00",
          },
        });
      const maintenance = (route) =>
        route.fulfill({
          status: 503,
          headers: {
            "Content-Type": "application/json;charset=utf-8",
            "X-Workbench-Maintenance": "1",
            "Retry-After": "60",
          },
          json: { error: "网站正在升级，预计今晚 22:00恢复" },
        });
      try {
        await page.route("**/api/public/maintenance", publicMaintenance);
        await page.route("**/auth/me", maintenance);
        await trigger(page, "focus");
        const portal = page.locator("#workbench-maintenance");
        await portal
          .getByRole("heading", {
            name: "网站正在升级，预计今晚 22:00恢复",
            exact: true,
          })
          .waitFor();
        await page.waitForFunction(() =>
          document.documentElement.hasAttribute("data-workbench-maintenance"),
        );
        assert.equal(await page.locator(".session-unconfirmed").count(), 0);
        assert.equal(
          await page.locator("#workbench-session-validation").count(),
          0,
        );
        assert.equal(
          await page.locator("html[data-workbench-session-hidden]").count(),
          0,
        );
        await sameMountedPdf(page);
        await page.screenshot({
          path: path.join(evidence, "maintenance-retained-pdf.png"),
        });
        // The private reader stays mounted beneath an opaque maintenance
        // portal. Verify the recovery control actually receives pointer hits;
        // internal visibility inheritance is not the user-facing contract.
        const recoveryButton = portal.getByRole("button", {
          name: "检查是否恢复",
          exact: true,
        });
        const recoveryBox = await recoveryButton.boundingBox();
        assert.ok(recoveryBox);
        assert.equal(
          await page.evaluate(
            ({ x, y, width, height }) =>
              Boolean(
                document
                  .elementFromPoint(x + width / 2, y + height / 2)
                  ?.closest("#workbench-maintenance"),
              ),
            recoveryBox,
          ),
          true,
        );
        enabled = false;
        await recoveryButton.click();
        await portal.waitFor({ state: "detached" });
        await page.locator(".reader-dialog").waitFor({ state: "visible" });
        await sameMountedPdf(page);
        assert.equal(await page.locator(".reader-dialog").isVisible(), true);
        await page.unroute("**/auth/me", maintenance);
        const verified = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/me" &&
            response.status() === 200,
        );
        await trigger(page, "focus");
        await verified;
        await sameMountedPdf(page);
        cases.push({
          maintenance503: true,
          expectedRestoreAt: "今晚 22:00",
          identityPreserved: true,
          draftAndCanvasRetained: true,
          resumedWithoutReload: true,
        });
      } finally {
        await context.close();
      }
    },
    "maintenance",
  );
  assert.deepEqual(pageErrors, []);
  failed = false;
} catch (error) {
  fs.writeFileSync(
    path.join(evidence, "session-revalidation-failure.json"),
    JSON.stringify(
      {
        error: safe(error.message),
        stack: safe(error.stack),
        checks,
        cases,
        pageErrors,
      },
      null,
      2,
    ) + "\n",
  );
  console.error("FAIL " + safe(error.message));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(
    path.join(evidence, "session-revalidation-results.json"),
    JSON.stringify(
      {
        version: readCurrentVersion(),
        passed: checks.length,
        total:
          onlyCase === "remaining"
            ? 4
            : onlyCase === "shell-tail"
              ? 3
              : onlyCase
                ? 1
                : 12,
        ...(onlyCase ? { targetedCase: onlyCase } : {}),
        failed,
        checks,
        cases,
        pageErrors,
        isolated: true,
        runtime:
          "built Worker + workerd + actual isolated local D1 + headless Chromium",
        limitations: [
          "Cases inject auth/me 503, network failures or 401; late-task also injects a task response 503 and holds login document navigation.",
          "Authentication, logout, cookie switching and recovery use the actual local Worker HTTP endpoints.",
          "Focus/visibility events are dispatched in headless Chromium; no native Safari or OS foreground changes.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  try {
    await browser?.close();
  } finally {
    await stop();
  }
  if (!failed) fs.rmSync(state, { recursive: true, force: true });
}
