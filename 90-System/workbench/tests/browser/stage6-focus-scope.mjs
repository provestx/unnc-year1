import { navigateWorkbench } from "./navigation-helpers.mjs";
// Actual built Workbench UI with an explicit synthetic native auth/data/v2 bridge.
// These cases dispatch blur/focus events; they do not claim OS or real-tab coverage.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { testWorker } from "./fixture.mjs";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE, OWNER } from "../fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
import { legacyIntakePageSchema } from "../../lib/stage2-contracts.ts";

const app = path.resolve(import.meta.dirname, "../..");
const fileSelector = ".intake-panel input[type=file]";
const draftSelector = ".intake-panel textarea";
const command =
  "node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage6-focus-scope.mjs";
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
const focusChecks = new WeakMap();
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
    `/tmp/stage6-focus-scope-${name}.json`,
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
      ownerPreview: true,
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
      "STAGE6_FOCUS_SCOPE_PROVENANCE " +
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

async function subject(t, actor = ALICE) {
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
  const token = bridge.fixture.tokens.get(actor);
  const session = {
    account: {
      id: actor,
      username: actor === OWNER ? "owner_demo" : "provestx",
      role: "user",
    },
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
      if (url.pathname !== "/api/local/v2/me") {
        const headers = { ...response.headers() };
        if (
          response.ok() &&
          request.method() === "GET" &&
          request.headers()["x-workbench-read-scope"] === "1"
        ) {
          assert.equal(headers["x-workbench-read-owner"], actor);
          assert.equal(
            decodeURIComponent(headers["x-workbench-read-grant"]),
            control.principal.grantRevision,
          );
          const effectivePrincipal = control.patch
            ? control.patch(control.principal)
            : control.principal;
          assert.equal(effectivePrincipal.accountId, actor);
          headers["x-workbench-read-owner"] = effectivePrincipal.accountId;
          headers["x-workbench-read-grant"] = encodeURIComponent(
            effectivePrincipal.grantRevision,
          );
        }
        return deliver(route, { response, headers });
      }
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
    const focusCheck = focusChecks.get(page);
    if (focusCheck) {
      await focusCheck;
      focusChecks.delete(page);
    }
    if (!page.isClosed()) {
      const storage = await page.evaluate(async () => ({
        local: Object.entries(localStorage),
        session: Object.entries(sessionStorage),
        databases: (await indexedDB.databases()).map((db) => db.name),
      }));
      assert.deepEqual(storage.session, []);
      assert.deepEqual(storage.databases, []);
      if ([401, 403].includes(control.status))
        assert.deepEqual(storage.local, []);
      const effectivePrincipal = control.patch
        ? control.patch(control.principal)
        : control.principal;
      if (control.expectedIntake)
        console.log(
          "STAGE6_CACHE_METADATA_KEYS " +
            JSON.stringify({
              accountId: actor,
              keys: storage.local.map(([, raw]) => JSON.parse(raw).key),
            }),
        );
      for (const [key, raw] of storage.local) {
        const entry = JSON.parse(raw);
        assert.equal(entry.accountId, actor);
        assert.ok(
          ["materials:loaded", "materials:library", "courses:catalog"].includes(
            entry.key,
          ) ||
            (control.expectedIntake &&
              ["queue:pending", "queue:review"].includes(entry.key)),
          "Unexpected persistent cache key: " + entry.key,
        );
        assert.equal(key, `unnc:device-result:v2:${actor}:${entry.key}`);
        assert.equal(typeof entry.savedAt, "number");
        assert.equal(entry.scope, effectivePrincipal.grantRevision);
        assert.doesNotMatch(
          raw,
          /"(?:answer|operationId|csrfToken|password|token)"\s*:/,
        );
        assert.ok(
          !raw.includes("SYNTHETIC_UNSAVED_SCOPE_TEXTAREA_ONLY"),
          "the actual unsaved draft must remain in memory",
        );
        if (
          ["queue:pending", "queue:review"].includes(entry.key) &&
          entry.value !== null
        ) {
          const metadata = legacyIntakePageSchema.parse(entry.value);
          assert.equal(metadata.nextCursor, null);
          assert.ok(metadata.items.length <= 1);
          for (const item of metadata.items) {
            assert.equal(item.intakeId, control.expectedIntake.intakeId);
            assert.equal(item.filename, control.expectedIntake.filename);
            assert.equal(item.state, "awaiting_confirmation");
            assert.equal(item.modelState, "complete");
            assert.equal(item.hasDraft, true);
            assert.equal(item.hasMaterial, false);
            assert.deepEqual(item.capacity, {
              pending: false,
              executing: false,
            });
          }
        }
      }
    }
    await drainRoutes(context);
    await context.close();
    contexts.delete(context);
  });
  await page.goto(worker.url + "/courses");
  await page.locator(fileSelector).waitFor({ state: "attached" });
  await ready(page);
  return { page, control };
}

for (const [actor, role] of [
  [ALICE, "user"],
  [OWNER, "platform_owner"],
]) {
  test(`native ${role} history uses only private learning and does not read legacy history`, async (t) => {
    const { page, control } = await subject(t, actor);
    assert.equal(control.principal.role, role);
    const legacyReads = [];
    page.on("request", (request) => {
      if (
        /^\/api\/local\/history(?:[/?]|$)/.test(new URL(request.url()).pathname)
      )
        legacyReads.push(request.url());
    });
    await navigateWorkbench(page, "练习记录");
    const panel = page.getByRole("region", {
      name: "我的私人练习",
      exact: true,
    });
    await panel.waitFor();
    await panel.getByText("暂无练习记录。", { exact: true }).waitFor();
    assert.equal(await page.locator(".history-view").count(), 0);
    assert.equal(
      await page.getByText("练习暂未开放", { exact: true }).count(),
      0,
    );
    assert.deepEqual(legacyReads, []);
    checks.push({ case: "native-history-only", role, legacyReads });
  });
}
async function ready(page) {
  const check = focusChecks.get(page);
  if (check) {
    await check;
    focusChecks.delete(page);
  }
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
  focusChecks.set(
    page,
    page
      .waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/local/v2/me",
      )
      .then(() => page.waitForTimeout(50)),
  );
  await page.evaluate(() => {
    window.__focusClockReal ??= Date.now.bind(Date);
    window.__focusClockOffset = (window.__focusClockOffset || 0) + 60_001;
    Date.now = () => window.__focusClockReal() + window.__focusClockOffset;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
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
async function openUpload(page) {
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  if (!(await dialog.isVisible())) {
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    try {
      await dialog.waitFor();
    } catch (error) {
      console.log(
        "SYNTHETIC_UPLOAD_DIALOG_STATE " +
          JSON.stringify(
            await page
              .evaluate(() => ({
                pathname: location.pathname,
                gates: [...document.documentElement.attributes]
                  .filter((attribute) =>
                    attribute.name.startsWith("data-workbench-"),
                  )
                  .map((attribute) => [attribute.name, attribute.value]),
                dialogs: [...document.querySelectorAll("dialog")].map(
                  (element) => ({
                    open: element.open,
                    modal: element.matches(":modal"),
                    hidden: element.hidden,
                  }),
                ),
                uploadButtons: [...document.querySelectorAll("button")]
                  .filter((button) => button.textContent?.trim() === "上传资料")
                  .map((button) => ({
                    disabled: button.disabled,
                    expanded: button.getAttribute("aria-expanded"),
                    controls: button.getAttribute("aria-controls"),
                  })),
              }))
              .catch(() => ({ unavailable: true })),
          ),
      );
      throw error;
    }
  }
}
async function selected(page, name) {
  await openUpload(page);
  await page.locator(fileSelector).setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
}

test(
  "v2 focus confirmation is silent; same scope/503 retain DOM, changed grants/caps and 401 clear it",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t);
    await selected(page, "SYNTHETIC_SCOPE_SELECTED.pdf");
    const upload = page.getByRole("button", {
      name: /^(直接保存到课程|上传并识别|上传并加入队列)$/,
      exact: true,
    });
    await upload.scrollIntoViewIfNeeded();
    const before = await remember(page, fileSelector);
    const authBefore = control.authCount,
      writesBefore = control.mutations.length;
    const held = holdMe(control);
    await focus(page);
    await held.arrived;
    assert.ok(
      control.authCount > authBefore,
      "auth/me already succeeded while v2/me remains held",
    );
    const pending = await probe(page, fileSelector);
    retained(pending, before);
    assert.equal(pending.pending, false);
    assert.equal(pending.inert, false);
    assert.equal(pending.hidden, false);
    assert.equal(control.mutations.length, writesBefore);
    held.release();
    await ready(page);
    retained(await probe(page, fileSelector), before);

    control.status = 503;
    const beforeUnavailable = control.meCount;
    await focus(page);
    await ready(page);
    const suspended = await probe(page, fileSelector);
    retained(suspended, before);
    assert.equal(suspended.hidden, false);
    assert.equal(suspended.sessionHidden, false);
    assert.equal(suspended.inert, false);
    assert.equal(suspended.pending, false);
    await page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/me" &&
        response.status() === 503,
    );
    await page.waitForTimeout(1200);
    assert.equal(
      control.meCount,
      beforeUnavailable + 2,
      "One focus check retries once and then stops",
    );
    assert.equal(
      await page.locator("#workbench-session-validation").count(),
      0,
    );
    retained(await probe(page, fileSelector), before);
    control.status = 200;
    await focus(page);
    await ready(page);
    retained(await probe(page, fileSelector), before);
    assert.equal((await probe(page, fileSelector)).hidden, false);

    // Reordered capabilities describe the same scope and must not reset editors.
    control.patch = (value) => ({
      ...value,
      capabilities: [...value.capabilities].reverse(),
    });
    await focus(page);
    await ready(page);
    retained(await probe(page, fileSelector), before);
    control.patch = (value) => ({
      ...value,
      grantRevision: "synthetic-focus-grant-2",
    });
    await focus(page);
    await ready(page);
    await page.waitForFunction(
      () => window.__scopeInput?.isConnected === false,
    );
    assert.deepEqual((await probe(page, fileSelector)).files, []);

    await selected(page, "SYNTHETIC_CAP_SCOPE_SELECTED.pdf");
    await remember(page, fileSelector);
    assert.ok(control.principal.capabilities.includes("own:tasks:write"));
    control.patch = (value) => ({
      ...value,
      grantRevision: "synthetic-focus-grant-2",
      capabilities: value.capabilities.filter(
        (capability) => capability !== "own:tasks:write",
      ),
    });
    await focus(page);
    await ready(page);
    await page.waitForFunction(
      () => window.__scopeInput?.isConnected === false,
    );
    assert.deepEqual((await probe(page, fileSelector)).files, []);

    await selected(page, "SYNTHETIC_EXPIRED_SCOPE_SELECTED.pdf");
    await remember(page, fileSelector);
    const expiredInput = await page.locator(fileSelector).elementHandle();
    assert.ok(expiredInput, "capture the real old input before navigation");
    const terminalClear = deferred();
    const proofNonce = randomUUID();
    await page.exposeBinding("__reportExpiredScopeClear", (source, proof) => {
      if (proof.nonce === proofNonce)
        terminalClear.resolve({
          proof,
          mainFrame: source.frame === page.mainFrame(),
        });
    });
    await expiredInput.evaluate((input, nonce) => {
      const originalDocument = input.ownerDocument;
      const observer = new MutationObserver(() => {
        if (input.isConnected) return;
        observer.disconnect();
        void window.__reportExpiredScopeClear({
          nonce,
          connected: input.isConnected,
          sameDocument: originalDocument === document,
          fileCount: document.querySelectorAll(".intake-panel input[type=file]")
            .length,
          privateTreeCount: document.querySelectorAll(
            ".stage2-workspace,.intake-panel",
          ).length,
          hidden: document.documentElement.hasAttribute(
            "data-workbench-session-hidden",
          ),
          gated: document.documentElement.hasAttribute(
            "data-workbench-revalidating",
          ),
          url: location.href,
        });
      });
      observer.observe(originalDocument.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-workbench-session-hidden",
          "data-workbench-revalidating",
        ],
      });
    }, proofNonce);
    control.loginHold = { arrived: deferred(), release: deferred() };
    releases.add(() => control.loginHold.release.resolve());
    control.status = 401;
    await focus(page);
    await control.loginHold.arrived.promise;
    // A held document request can suspend Runtime/ElementHandle evaluation.
    // The original document reports its real node's removal during the clear;
    // no navigation timeout or missing window variable counts as proof.
    let proofTimer;
    const clear = await Promise.race([
      terminalClear.promise,
      new Promise((_, reject) => {
        proofTimer = setTimeout(
          () =>
            reject(
              new Error("No old-document private-clear proof within 5000ms"),
            ),
          5000,
        );
      }),
    ]).finally(() => clearTimeout(proofTimer));
    assert.equal(clear.mainFrame, true);
    assert.equal(clear.proof.sameDocument, true);
    assert.equal(clear.proof.connected, false);
    assert.equal(
      clear.proof.fileCount,
      0,
      "401 removes private editors even while navigation is held",
    );
    assert.equal(clear.proof.privateTreeCount, 0);
    assert.equal(clear.proof.hidden, true);
    assert.equal(clear.proof.gated, true);
    assert.equal(clear.proof.url, worker.url + "/courses");
    control.loginHold.release.resolve();
    await page.waitForURL(worker.url + "/auth/login");
    await page.getByLabel("用户名", { exact: true }).waitFor();
    assert.equal(await page.locator(fileSelector).count(), 0);
    assert.deepEqual(
      await page.evaluate(() => Object.entries(localStorage)),
      [],
    );
    assert.equal(control.mutations.length, writesBefore);
    checks.push({
      case: "file-scope",
      authCount: control.authCount,
      v2MeCount: control.meCount,
      mutations: control.mutations,
      heldAfterAuth: true,
      sameScopeRetained: true,
      temporary503RetainedVisible: true,
      automaticUnavailableRetries: 1,
      grantAndCapsReset: true,
      expired401Cleared: true,
      terminalClear: clear.proof,
    });
  },
);

test("known v2 403 clears the mounted private file input after a silent focus check", async (t) => {
  const { page, control } = await subject(t);
  await selected(page, "SYNTHETIC_FORBIDDEN_SCOPE_SELECTED.pdf");
  const input = await page.locator(fileSelector).elementHandle();
  assert.ok(input);
  const cleared = deferred();
  await page.exposeBinding("__reportForbiddenScopeClear", (_, proof) =>
    cleared.resolve(proof),
  );
  await input.evaluate((element) => {
    const observer = new MutationObserver(() => {
      if (element.isConnected) return;
      observer.disconnect();
      void window.__reportForbiddenScopeClear({
        connected: element.isConnected,
        privateInputCount: document.querySelectorAll(
          ".intake-panel input[type=file]",
        ).length,
        hidden: document.documentElement.hasAttribute(
          "data-workbench-session-hidden",
        ),
      });
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  });
  control.loginHold = { arrived: deferred(), release: deferred() };
  releases.add(() => control.loginHold.release.resolve());
  control.status = 403;
  await focus(page);
  await control.loginHold.arrived.promise;
  let timer;
  const proof = await Promise.race([
    cleared.promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("No 403 old-document clear proof")),
        5000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  assert.deepEqual(proof, {
    connected: false,
    privateInputCount: 0,
    hidden: true,
  });
  control.loginHold.release.resolve();
  await page.waitForURL(
    (destination) => destination.pathname === "/auth/login",
  );
  assert.equal(await page.locator(fileSelector).count(), 0);
  assert.equal(control.mutations.length, 0);
  checks.push({ case: "known-403", privateInputCleared: true });
});

test(
  "actual intake draft textarea retains selection, focus, scroll and unsaved text across held same-principal validation",
  { timeout: 120000 },
  async (t) => {
    const { page, control } = await subject(t);
    const filename = "SYNTHETIC_SCOPE_DRAFT.pdf";
    const csrfToken = await bridge.fixture.api.tokenHash(
      "csrf:" + bridge.fixture.tokens.get(ALICE),
    );
    const staged = await page.evaluate(
      async ({ bytes, filename, csrfToken }) => {
        const form = new FormData();
        form.set("contractVersion", "unnc-stage2-v1");
        form.set("operationId", crypto.randomUUID());
        form.set("filename", filename);
        form.set(
          "file",
          new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
          filename,
        );
        const response = await fetch("/api/local/v2/intake/upload", {
          method: "POST",
          headers: { "X-Workbench-CSRF": csrfToken },
          body: form,
        });
        return { status: response.status, value: await response.json() };
      },
      { bytes: [...textPdf()], filename, csrfToken },
    );
    assert.equal(staged.status, 200);
    await bridge.fixture.flush();
    let draftState = await page.evaluate(async (intakeId) => {
      const response = await fetch(
        "/api/local/v2/intake/status?intakeId=" + intakeId,
      );
      return { status: response.status, value: await response.json() };
    }, staged.value.intakeId);
    assert.equal(draftState.status, 200);
    assert.equal(draftState.value.state, "awaiting_confirmation");
    assert.equal(draftState.value.modelJob.state, "queued");
    const modelOperationId = draftState.value.modelJob.operationId;
    draftState = await page.evaluate(
      async ({ input, csrfToken }) => {
        const response = await fetch("/api/local/v2/intake/draft", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-CSRF": csrfToken,
          },
          body: JSON.stringify(input),
        });
        return { status: response.status, value: await response.json() };
      },
      {
        input: {
          contractVersion: draftState.value.contractVersion,
          operationId: modelOperationId,
          intakeId: draftState.value.intakeId,
          expectedRevision: draftState.value.revision,
        },
        csrfToken,
      },
    );
    assert.equal(draftState.status, 200);
    assert.equal(draftState.value.state, "awaiting_confirmation");
    assert.equal(draftState.value.modelJob.operationId, modelOperationId);
    assert.equal(draftState.value.modelJob.state, "complete");
    control.expectedIntake = { intakeId: draftState.value.intakeId, filename };
    await page.getByText("待归档与较早上传的资料", { exact: true }).click();
    const review = page.getByRole("region", {
      name: "待核对资料",
      exact: true,
    });
    await review
      .getByRole("button", { name: /^(查看|刷新)待核对资料$/ })
      .click();
    await review
      .locator("li")
      .filter({
        has: page.getByRole("heading", { name: filename, exact: true }),
      })
      .getByRole("button", { name: "继续核对并归档", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "核对待归档资料", exact: true })
      .waitFor();
    // Native textarea children can contribute its initial value to the wrapping
    // label's accessible name. Keep the real task/label scope without requiring
    // an exact name that incorrectly excludes that initial synthetic body.
    const textarea = page
      .locator(".intake-panel .intake-task")
      .getByRole("textbox", { name: /^说明/ });
    await textarea.waitFor({ timeout: 40000 });
    assert.equal(await textarea.count(), 1);
    await textarea.fill("SYNTHETIC_UNSAVED_SCOPE_TEXTAREA_ONLY");
    await textarea.focus();
    await textarea.evaluate((element) =>
      element.setSelectionRange(4, 17, "backward"),
    );
    const before = await remember(page, draftSelector);
    assert.equal(before.focused, true);
    assert.equal(before.start, 4);
    assert.equal(before.end, 17);
    assert.equal(before.direction, "backward");
    const writesBefore = control.mutations.length,
      authBefore = control.authCount;
    const held = holdMe(control);
    await focus(page);
    await held.arrived;
    assert.ok(control.authCount > authBefore);
    const pending = await probe(page, draftSelector);
    retained(pending, before);
    assert.equal(pending.pending, false);
    assert.equal(pending.inert, false);
    assert.equal(pending.hidden, false);
    assert.equal(await textarea.isEditable(), true);
    assert.equal((await probe(page, draftSelector)).value, before.value);
    assert.equal(control.mutations.length, writesBefore);
    held.release();
    await ready(page);
    await page.waitForFunction(
      () => document.activeElement === window.__scopeInput,
    );
    const restored = await probe(page, draftSelector);
    retained(restored, before, true);
    assert.equal(restored.hidden, false);
    assert.equal(restored.inert, false);
    assert.equal(control.mutations.length, writesBefore);
    assert.ok(
      control.mutations.some((request) => request.path.includes("/intake/")),
      "The textarea belongs to a real HTTP-created synthetic draft",
    );
    checks.push({
      case: "actual-draft-caret",
      authCount: control.authCount,
      v2MeCount: control.meCount,
      mutations: control.mutations,
      preserved: {
        value: restored.value,
        start: restored.start,
        end: restored.end,
        direction: restored.direction,
        focused: restored.focused,
        scrollY: restored.scrollY,
      },
    });
  },
);
