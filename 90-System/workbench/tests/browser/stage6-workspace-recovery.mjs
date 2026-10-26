// Actual built Workbench UI with an explicit synthetic native auth/data/v2 bridge.
// These cases dispatch blur/focus events; they do not claim OS or real-tab coverage.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { testWorker } from "./fixture.mjs";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
import { COURSE, COURSE_ID, textPdf } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const evidence = path.resolve(
  process.env.STAGE6_RECOVERY_EVIDENCE_DIR ||
    path.join(app, "outputs/stage6-workspace-recovery"),
);
fs.mkdirSync(evidence, { recursive: true });
const fileSelector = ".intake-panel input[type=file]";
const command =
  "node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage6-workspace-recovery.mjs";
const limitations =
  "Actual built React UI and disposable local Worker/D1. Native account auth/data/v2 responses are an explicit synthetic bridge, not public auth integration acceptance. Only dispatched blur/focus events are covered; OS switching and real tab activation are unverified. Bundled Chrome PDF-viewer resources remain blocked; original HTTP delivery is verified, not native viewer rendering.";
const errors = [],
  external = [],
  blockedInternal = [],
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
      "tests/browser/stage6-workspace-recovery.mjs",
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
    path.join(evidence, `${name}.json`),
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
      "STAGE6_WORKSPACE_RECOVERY_PROVENANCE " +
        JSON.stringify({
          head: sourceBefore.head,
          status: sourceBefore.status,
          sourceAndBuildHashCount: Object.keys(sourceBefore.hashes).length,
          dependencies: sourceBefore.dependencies,
          node: sourceBefore.node,
          command,
          limitations,
          beforeSnapshot: path.join(evidence, "before.json"),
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
    blockedInternal,
    cancellations,
    routeErrors,
    bridgeFailures: bridge?.failures,
    browser: browser?.version(),
    command,
    limitations,
  };
  save("report", report);
  console.log("STAGE6_WORKSPACE_RECOVERY_REPORT " + JSON.stringify(report));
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

async function subject(
  t,
  width = 1280,
  readStatus = {},
  olderMaterialList = false,
) {
  const context = await browser.newContext({
    viewport: { width, height: width < 800 ? 844 : 900 },
  });
  contexts.add(context);
  pendingRoutes.set(context, new Set());
  await context.route(
    "**/*",
    trackedRoute(context, async (route) => {
      const url = new URL(route.request().url());
      if (
        (url.protocol === "chrome:" && url.hostname === "resources") ||
        (url.protocol === "chrome-extension:" &&
          url.hostname === "mhjfbmdgcfjbbpaeojofohoefgiehjai")
      ) {
        blockedInternal.push(url.href);
        return route.abort();
      }
      const origin = url.origin;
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
    readStatus,
    reads: [],
    originals: [],
    taskWorkspaces: [],
    readHold: null,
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
      const own = {
        ...data,
        account: session.account,
        userRole: "user",
        accountPreview: true,
      };
      // Match cacheTaskWorkspace's server-read shell; local editor contents
      // and these private learning collections must never enter this cache.
      const snapshot = { ...own };
      for (const key of [
        "questions",
        "sessions",
        "feedback",
        "recordings",
        "cloudSync",
      ])
        delete snapshot[key];
      control.taskWorkspaces.push(snapshot);
      await deliver(route, {
        json: own,
      });
    }),
  );
  await context.route(
    "**/api/local/v2/**",
    trackedRoute(context, async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (![worker.url, bridge.origin].includes(url.origin)) {
        external.push(request.url());
        return route.abort();
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        control.mutations.push({
          path: url.pathname,
          method: request.method(),
        });
      control.reads.push({ path: url.pathname, method: request.method() });
      if (control.readStatus[url.pathname])
        return deliver(route, {
          status: control.readStatus[url.pathname],
          json: { error: "SYNTHETIC_READ_UNAVAILABLE" },
        });
      if (control.readHold?.path === url.pathname) {
        control.readHold.arrived.resolve();
        await control.readHold.release.promise;
      }
      const response = await route.fetch({
        url: bridge.origin + url.pathname + url.search,
        headers: {
          ...request.headers(),
          origin: bridge.origin,
          cookie: "workbench-local=" + token,
        },
      });
      if (url.pathname === "/api/local/v2/materials/original") {
        const bytes = await response.body();
        control.originals.push({
          originalId: url.searchParams.get("originalId"),
          status: response.status(),
          cacheControl: response.headers()["cache-control"],
          sha256: hash(bytes),
        });
        return deliver(route, { response, body: bytes });
      }
      if (
        url.pathname === "/api/local/v2/materials/mine" &&
        olderMaterialList
      ) {
        assert.equal(response.status(), 200);
        const value = await response.json();
        // Supported older read models omit only the optional display originalId.
        // Keep genuine owned metadata and response identity/format headers.
        const headers = { ...response.headers() };
        delete headers["content-length"];
        delete headers["content-encoding"];
        return deliver(route, {
          status: response.status(),
          headers,
          json: {
            ...value,
            materials: value.materials.map((item) => {
              const older = { ...item };
              delete older.originalId;
              return older;
            }),
          },
        });
      }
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
      assert.deepEqual(storage.session, []);
      assert.deepEqual(storage.databases, []);
      const readModelKeys = storage.local
        .map(([, raw]) => JSON.parse(raw).key)
        .sort();
      if (olderMaterialList) {
        // The task shell is an optional cache of a successful identity-bound read.
        assert.ok(
          readModelKeys.filter((key) => key === "tasks:workspace").length <= 1,
        );
        assert.deepEqual(
          readModelKeys.filter((key) => key !== "tasks:workspace"),
          [
            "courses:catalog",
            "materials:library",
            "materials:loaded",
            "ui:materials:page",
          ],
          "actual device read-model inventory: " +
            JSON.stringify(readModelKeys),
        );
      }
      assert.ok(
        storage.local.length <= 5,
        JSON.stringify(storage.local.map(([key]) => key)),
      );
      for (const [key, raw] of storage.local) {
        const entry = JSON.parse(raw);
        assert.deepEqual(Object.keys(entry).sort(), [
          "accountId",
          "key",
          "savedAt",
          "scope",
          "value",
        ]);
        assert.equal(entry.accountId, ALICE);
        assert.equal(key, `unnc:device-result:v2:${ALICE}:${entry.key}`);
        assert.equal(entry.scope, control.principal.grantRevision);
        assert.equal(typeof entry.savedAt, "number");
        assert.ok(
          [
            "courses:catalog",
            "materials:library",
            "materials:loaded",
            "queue:pending",
            "queue:review",
          ].includes(entry.key) ||
            (olderMaterialList &&
              ["ui:materials:page", "tasks:workspace"].includes(entry.key)),
          "Unexpected device read model: " +
            JSON.stringify({
              key: entry.key,
              valueType: Array.isArray(entry.value)
                ? "array"
                : typeof entry.value,
              fields:
                entry.value && typeof entry.value === "object"
                  ? Object.entries(entry.value).map(([field, value]) => ({
                      field,
                      type: Array.isArray(value) ? "array" : typeof value,
                    }))
                  : [],
            }),
        );
        assert.doesNotMatch(
          raw,
          /"(?:answer|operationId|csrfToken|password|token|accessToken|refreshToken|authorization|cookie)"\s*:/i,
        );
        assert.doesNotMatch(
          raw,
          /SYNTHETIC_(?:UNSAVED_LIBRARY_RECOVERY|DRAFT_A|DRAFT_B_CHANGED|TASK_SELECTION_RETAINED)/,
        );
        if (entry.key === "courses:catalog")
          assert.deepEqual(entry.value, [COURSE]);
        else if (entry.key === "materials:loaded")
          assert.equal(typeof entry.value, "boolean");
        else if (entry.key === "ui:materials:page") {
          assert.equal(olderMaterialList, true);
          assert.deepEqual(Object.keys(entry.value).sort(), [
            "all",
            "page",
            "scope",
          ]);
          assert.equal(entry.value.scope, JSON.stringify([COURSE_ID, ""]));
          assert.equal(entry.value.all, false);
          assert.equal(entry.value.page, 1);
        } else if (entry.key === "tasks:workspace") {
          assert.equal(olderMaterialList, true);
          assert.equal(entry.value.account?.id, ALICE);
          assert.equal(entry.value.userRole, "user");
          assert.equal(entry.value.accountPreview, true);
          for (const key of [
            "questions",
            "sessions",
            "feedback",
            "recordings",
            "cloudSync",
          ])
            assert.equal(Object.hasOwn(entry.value, key), false);
          assert.ok(
            control.taskWorkspaces.some((value) =>
              isDeepStrictEqual(value, entry.value),
            ),
            "task cache must equal a genuine delivered server-read shell",
          );
        } else if (["queue:pending", "queue:review"].includes(entry.key)) {
          assert.deepEqual(Object.keys(entry.value).sort(), [
            "contractVersion",
            "items",
            "nextCursor",
          ]);
          assert.equal(entry.value.contractVersion, "unnc-stage2-v1");
          assert.ok(
            Array.isArray(entry.value.items) && entry.value.items.length <= 50,
          );
          assert.ok(
            entry.value.nextCursor === null ||
              typeof entry.value.nextCursor === "string",
          );
          for (const item of entry.value.items) {
            assert.deepEqual(Object.keys(item).sort(), [
              "attempt",
              "capacity",
              "course",
              "failureCode",
              "filename",
              "hasDraft",
              "hasMaterial",
              "intakeId",
              "modelState",
              "retentionUntil",
              "revision",
              "state",
              "updatedAt",
              "uploadedAt",
            ]);
            assert.deepEqual(Object.keys(item.capacity).sort(), [
              "executing",
              "pending",
            ]);
            if (item.course !== null)
              assert.deepEqual(Object.keys(item.course).sort(), [
                "courseId",
                "name",
              ]);
          }
        } else {
          assert.ok(Array.isArray(entry.value));
          for (const item of entry.value) {
            assert.ok(
              Object.keys(item).every((field) =>
                [
                  "materialVersionId",
                  "filename",
                  "displayName",
                  "nameRevision",
                  "courseId",
                  "committedAt",
                  "uploadedAt",
                  "originalId",
                ].includes(field),
              ),
            );
            assert.equal(typeof item.materialVersionId, "string");
            assert.equal(typeof item.filename, "string");
          }
        }
      }
    }
    await drainRoutes(context);
    await context.close();
    contexts.delete(context);
  });
  await page.goto(worker.url + "/courses?course=" + COURSE_ID);
  await page.locator(fileSelector).waitFor({ state: "attached" });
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
async function openUpload(page) {
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  if (!(await dialog.isVisible())) {
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    await dialog.waitFor();
  }
}
async function closeUpload(page) {
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog
    .getByRole("button", { name: "关闭上传卡片", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
}
async function selected(page, name) {
  await openUpload(page);
  await page.locator(fileSelector).setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
}

async function openReview(page) {
  const dialog = page.getByRole("dialog", {
    name: "核对待归档资料",
    exact: true,
  });
  if (!(await dialog.isVisible())) {
    await page
      .getByRole("region", { name: "待核对资料", exact: true })
      .locator("li")
      .filter({
        has: page.getByRole("heading", {
          name: page.reviewFilename,
          exact: true,
        }),
      })
      .getByRole("button", { name: "继续核对并归档", exact: true })
      .click();
    await dialog.waitFor();
  }
}
async function closeReview(page) {
  const dialog = page.getByRole("dialog", {
    name: "核对待归档资料",
    exact: true,
  });
  await dialog.getByRole("button", { name: "关闭核对", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}
async function editableDraft(page) {
  page.reviewFilename =
    "SYNTHETIC_LIBRARY_DRAFT_" + crypto.randomUUID() + ".pdf";
  let draft = await bridge.fixture.upload(
    ALICE,
    textPdf(),
    page.reviewFilename,
  );
  assert.equal(draft.state, "awaiting_confirmation");
  if (draft.modelJob.state === "queued") {
    const generated = await bridge.fixture.call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: draft.contractVersion,
        operationId: draft.modelJob.operationId,
        intakeId: draft.intakeId,
        expectedRevision: draft.revision,
      },
    });
    assert.equal(generated.status, 200);
    draft = await generated.json();
  }
  assert.equal(draft.state, "awaiting_confirmation");
  assert.equal(draft.modelJob.state, "complete");
  await page.getByText("待归档与较早上传的资料", { exact: true }).click();
  await page
    .getByRole("region", { name: "待核对资料", exact: true })
    .getByRole("button", { name: /^(查看|刷新)待核对资料$/, exact: true })
    .click();
  await openReview(page);
  const textarea = page.locator(
    ".processing-review-dialog .intake-panel .intake-task textarea",
  );
  await textarea.waitFor({ timeout: 40000 });
  return textarea;
}

const coursePath = "/api/local/v2/courses";
const libraryPath = "/api/local/v2/materials/mine";
const previewPath = "/api/local/v2/materials/preview";
function count(control, pathname) {
  return control.reads.filter((item) => item.path === pathname).length;
}
function holdRead(control, pathname) {
  const value = { path: pathname, arrived: deferred(), release: deferred() };
  control.readHold = value;
  const release = () => {
    value.release.resolve();
    if (control.readHold === value) control.readHold = null;
  };
  releases.add(release);
  return { arrived: value.arrived.promise, release };
}
async function rememberFile(page, name) {
  await selected(page, name);
  await page
    .locator(fileSelector)
    .evaluate((element) => (window.__readFile = element));
  await closeUpload(page);
}
async function readState(page, control) {
  return {
    reads: structuredClone(control.reads),
    alerts: await page
      .locator('.stage2-workspace [role="alert"]')
      .allTextContents(),
    file: await page.locator(fileSelector).evaluate((element) => ({
      same: element === window.__readFile,
      files: [...element.files].map((file) => file.name),
    })),
    width: await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    })),
  };
}
async function capture(page, name) {
  await page.screenshot({
    path: path.join(evidence, `${name}.png`),
    fullPage: true,
  });
  fs.writeFileSync(
    path.join(evidence, `${name}.aria.txt`),
    await page.locator("body").ariaSnapshot(),
  );
}
test(
  "course retry clears only its error, retains selected file and deduplicates rapid clicks",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t, 320, {
      [coursePath]: 503,
      [libraryPath]: 503,
    });
    await openUpload(page);
    await page
      .getByRole("alert")
      .filter({ hasText: "课程目录读取未完成" })
      .waitFor();
    await page
      .getByRole("alert")
      .filter({ hasText: "本人课件列表读取未完成" })
      .waitFor();
    await rememberFile(page, "SYNTHETIC_COURSE_RETRY_FILE.pdf");
    const before = await readState(page, control),
      requests = count(control, coursePath);
    delete control.readStatus[coursePath];
    const held = holdRead(control, coursePath);
    await openUpload(page);
    const retry = page.getByRole("button", {
      name: "重新读取课程目录",
      exact: true,
    });
    // Same-turn double activation checks the synchronous lock before React renders disabled.
    await retry.evaluate((button) => {
      button.click();
      button.click();
    });
    await held.arrived;
    assert.equal(count(control, coursePath), requests + 1);
    await page
      .getByRole("button", { name: "正在重新读取课程目录…", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "正在重新读取课程目录…", exact: true })
        .isDisabled(),
      true,
    );
    held.release();
    await page
      .getByRole("alert")
      .filter({ hasText: "课程目录读取未完成" })
      .waitFor({ state: "detached" });
    const after = await readState(page, control);
    await capture(page, "course-recovered-library-still-failed");
    checks.push({ case: "course-retry", before, after });
    assert.equal(count(control, coursePath), requests + 1);
    assert.equal(count(control, libraryPath), 1);
    assert.deepEqual(after.file, {
      same: true,
      files: ["SYNTHETIC_COURSE_RETRY_FILE.pdf"],
    });
    assert.deepEqual(after.alerts, ["本人课件列表读取未完成，请稍后重试。"]);
    assert.equal(after.width.document, 320);
  },
);
test(
  "library keyboard retry preserves an actual owned public-handler draft and clears its error",
  { timeout: 120000 },
  async (t) => {
    const { page, control } = await subject(t, 390, { [libraryPath]: 503 });
    await page
      .getByRole("alert")
      .filter({ hasText: "本人课件列表读取未完成" })
      .waitFor();
    const textarea = await editableDraft(page);
    await textarea.fill("SYNTHETIC_UNSAVED_LIBRARY_RECOVERY");
    await textarea.evaluate((element) => {
      window.__readDraft = element;
      element.setSelectionRange(4, 17, "backward");
    });
    await closeReview(page);
    const requests = count(control, libraryPath);
    delete control.readStatus[libraryPath];
    const held = holdRead(control, libraryPath);
    const retry = page.getByRole("button", {
      name: "重新读取本人课件",
      exact: true,
    });
    await retry.focus();
    await page.keyboard.press("Enter");
    await held.arrived;
    assert.equal(count(control, libraryPath), requests + 1);
    const busy = page.getByRole("button", {
      name: "正在重新读取本人课件…",
      exact: true,
    });
    assert.equal(await busy.isDisabled(), true);
    await busy.evaluate((button) => {
      button.click();
      button.click();
    });
    held.release();
    await page
      .getByRole("alert")
      .filter({ hasText: "本人课件列表读取未完成" })
      .waitFor({ state: "detached" });
    const state = await textarea.evaluate((element) => ({
      same: element === window.__readDraft,
      value: element.value,
      start: element.selectionStart,
      end: element.selectionEnd,
      direction: element.selectionDirection,
    }));
    const alerts = await page
      .locator('.stage2-workspace [role="alert"]')
      .allTextContents();
    await capture(page, "library-keyboard-recovered-draft");
    checks.push({
      case: "library-retry",
      state,
      reads: structuredClone(control.reads),
      alerts,
    });
    assert.equal(count(control, libraryPath), requests + 1);
    assert.deepEqual(state, {
      same: true,
      value: "SYNTHETIC_UNSAVED_LIBRARY_RECOVERY",
      start: 4,
      end: 17,
      direction: "backward",
    });
    assert.deepEqual(alerts, []);
  },
);
test(
  "older read-model original fallback keyboard retry preserves selected upload and stays within mobile viewport",
  { timeout: 120000 },
  async (t) => {
    const filename = "SYNTHETIC_PREVIEW_RETRY.pdf";
    const uploaded = await bridge.fixture.upload(
      ALICE,
      Buffer.from(textPdf()),
      filename,
    );
    const confirmed = await bridge.fixture.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: bridge.fixture.confirmation(uploaded),
    });
    assert.equal(confirmed.status, 200);
    const receipt = await confirmed.json();
    await bridge.fixture.flush();
    const { page, control } = await subject(
      t,
      320,
      { [previewPath]: 503 },
      true,
    );
    await rememberFile(page, "SYNTHETIC_PREVIEW_PENDING_UPLOAD.pdf");
    const mutations = control.mutations.length;
    const decisionErrors = [];
    const decision = page.waitForEvent("dialog");
    page.once("dialog", (dialog) => {
      void dialog.accept().catch((error) => decisionErrors.push(error.message));
    });
    await page.getByRole("button", { name: filename, exact: true }).click();
    assert.equal(
      (await decision).message(),
      "当前有未保存的内容或正在处理的操作。继续离开吗？",
    );
    assert.deepEqual(decisionErrors, []);
    const card = page.getByRole("dialog", { name: filename, exact: true });
    await card.getByRole("button", { name: "打开资料", exact: true }).click();
    await card
      .getByRole("alert")
      .filter({ hasText: "原件暂时无法打开，请稍后重试。" })
      .waitFor();
    const before = await readState(page, control),
      requests = count(control, previewPath);
    delete control.readStatus[previewPath];
    const held = holdRead(control, previewPath);
    const retry = card.getByRole("button", {
      name: "打开资料",
      exact: true,
    });
    await retry.focus();
    const opened = page.waitForEvent("popup");
    const readback = page.context().waitForEvent("response", {
      predicate: (response) => {
        const url = new URL(response.url());
        return (
          url.origin === worker.url &&
          url.pathname === "/api/local/v2/materials/original" &&
          url.searchParams.get("originalId") === uploaded.receipt.originalId
        );
      },
    });
    void readback.catch(() => {});
    await page.keyboard.press("Enter");
    await held.arrived;
    assert.equal(count(control, previewPath), requests + 1);
    assert.equal(await retry.isDisabled(), true);
    await card.getByText("正在打开原件…", { exact: true }).waitFor();
    held.release();
    const original = await opened;
    await card
      .getByRole("alert")
      .filter({ hasText: "原件暂时无法打开，请稍后重试。" })
      .waitFor({ state: "detached" });
    const downloaded = await readback;
    assert.equal(original.context(), page.context());
    assert.equal(downloaded.status(), 200);
    assert.equal(downloaded.headers()["cache-control"], "private, no-store");
    assert.ok(control.originals.length >= 1);
    for (const value of control.originals) {
      assert.equal(value.originalId, uploaded.receipt.originalId);
      assert.equal(value.status, 200);
      assert.equal(value.cacheControl, "private, no-store");
      assert.equal(value.sha256, hash(Buffer.from(textPdf())));
    }
    assert.equal(control.mutations.length, mutations);
    const after = await readState(page, control);
    await capture(page, "original-keyboard-recovered-file");
    checks.push({
      case: "original-retry",
      before,
      after,
      materialVersionId: receipt.materialVersionId,
    });
    assert.equal(count(control, previewPath), requests + 1);
    assert.deepEqual(after.file, {
      same: true,
      files: ["SYNTHETIC_PREVIEW_PENDING_UPLOAD.pdf"],
    });
    assert.deepEqual(after.alerts, [
      "此材料的本人上传状态尚不能确认，请刷新后重试。",
    ]);
    assert.equal(after.width.document, 320);
  },
);

test(
  "401 during a pending course retry removes private UI before held navigation",
  { timeout: 90000 },
  async (t) => {
    const { page, control } = await subject(t, 390, { [coursePath]: 503 });
    await openUpload(page);
    await page
      .getByRole("alert")
      .filter({ hasText: "课程目录读取未完成" })
      .waitFor();
    await rememberFile(page, "SYNTHETIC_RETRY_REVOKED_FILE.pdf");
    delete control.readStatus[coursePath];
    const held = holdRead(control, coursePath);
    await openUpload(page);
    await page
      .getByRole("button", { name: "重新读取课程目录", exact: true })
      .click();
    await held.arrived;
    const input = await page.locator(fileSelector).elementHandle();
    assert.ok(input);
    const terminalClear = deferred(),
      proofNonce = randomUUID();
    await page.exposeBinding("__reportRetryScopeClear", (source, proof) => {
      if (proof.nonce === proofNonce)
        terminalClear.resolve({
          proof,
          mainFrame: source.frame === page.mainFrame(),
        });
    });
    await input.evaluate((input, nonce) => {
      const oldDocument = input.ownerDocument;
      const observer = new MutationObserver(() => {
        if (input.isConnected) return;
        observer.disconnect();
        void window.__reportRetryScopeClear({
          nonce,
          connected: input.isConnected,
          sameDocument: oldDocument === document,
          privateTreeCount: document.querySelectorAll(
            ".stage2-workspace,.intake-panel",
          ).length,
          retryCount: document.querySelectorAll(".stage2-workspace button")
            .length,
          hidden: document.documentElement.hasAttribute(
            "data-workbench-session-hidden",
          ),
          gated: document.documentElement.hasAttribute(
            "data-workbench-revalidating",
          ),
          url: location.href,
        });
      });
      observer.observe(oldDocument.documentElement, {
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
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 60_001;
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    await control.loginHold.arrived.promise;
    let timer;
    const clear = await Promise.race([
      terminalClear.promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("Missing old-document retry-clear proof")),
          5000,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    assert.equal(clear.mainFrame, true);
    assert.equal(clear.proof.connected, false);
    assert.equal(clear.proof.sameDocument, true);
    assert.equal(clear.proof.privateTreeCount, 0);
    assert.equal(clear.proof.retryCount, 0);
    assert.equal(clear.proof.hidden, true);
    assert.equal(clear.proof.gated, true);
    assert.equal(clear.proof.url, worker.url + "/courses?course=" + COURSE_ID);
    held.release();
    control.loginHold.release.resolve();
    await page.waitForURL(worker.url + "/auth/login");
    await page.getByLabel("用户名", { exact: true }).waitFor();
    assert.equal(await page.locator(fileSelector).count(), 0);
    await capture(page, "pending-retry-401-login");
    checks.push({
      case: "pending-retry-401",
      clear,
      reads: structuredClone(control.reads),
    });
  },
);
