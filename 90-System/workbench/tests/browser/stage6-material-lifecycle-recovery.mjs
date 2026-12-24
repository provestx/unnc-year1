// Actual React + public ordinary-account routes + isolated local D1 only.
// No identity-isolation/admin audit, production resources or real models.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { COURSE, textPdf } from "../fixtures/stage2-dataset.mjs";
import { ALICE } from "../fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const lifecyclePath = (id) =>
  "/api/local/v2/materials/lifecycle?materialVersionId=" + id;
const panel = (page) =>
  page.getByRole("region", { name: "本人材料撤回与回收站", exact: true });
const restore = (page) =>
  panel(page).getByRole("button", { name: "恢复到本人资料", exact: true });
const reconcile = (page) =>
  panel(page).getByRole("button", {
    name: "核对冲突材料最新状态",
    exact: true,
  });
const withdraw = (page) =>
  panel(page).getByRole("button", {
    name: "删除此资料",
    exact: true,
  });
const originals = (page) =>
  page.locator(
    '.material-preview a[href^="/api/local/v2/materials/original?originalId="]',
  );
let browser;

before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const sources = [
    "tests/browser/stage6-material-lifecycle-recovery.mjs",
    "app/materials/MaterialLifecyclePanel.tsx",
    "lib/materials/lifecycle-client.ts",
    "cloud/materials/lifecycle.ts",
    "scripts/stage2-preview.mjs",
    "tests/fixtures/stage4-runtime-fixture.mjs",
    "package-lock.json",
  ];
  console.log(
    "STAGE6_MATERIAL_RECOVERY_BROWSER_PROVENANCE " +
      JSON.stringify({
        head: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        status: execFileSync("git", ["status", "--porcelain"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        node: process.version,
        chromium: browser.version(),
        runtime:
          "actual React + loopback public routes + isolated Miniflare D1",
        model: "synthetic only; no real-model sends",
        limitations:
          "no production, full-app build or identity-isolation audit",
        hashes: Object.fromEntries(
          sources.map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
      }),
  );
});
after(async () => browser?.close());

async function open(t, { failTrash = false } = {}) {
  const preview = await startStage2Preview({
    lifecycle: true,
    runtime: "D1",
    mode: "synthetic",
    requestDrivenIntake: true,
  });
  const contexts = [];
  const external = [];
  const errors = [];
  const requests = [];
  const responses = [];
  async function sameAccount(name) {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== preview.origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    if (failTrash && name === "primary")
      await context.route("**/api/local/v2/materials/trash", (route) =>
        route.abort("failed"),
      );
    const page = await context.newPage();
    page.on("dialog", (dialog) =>
      /从本人资料中移除，并隐藏 \d+ 道关联练习题/.test(dialog.message())
        ? dialog.accept()
        : dialog.dismiss(),
    );
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/local/v2/materials/"))
        requests.push({
          name,
          path: url.pathname + url.search,
          method: request.method(),
          body: request.postData(),
        });
    });
    page.on("response", (response) => {
      if (
        new URL(response.url()).pathname.startsWith("/api/local/v2/materials/")
      )
        responses.push({
          status: response.status(),
          headers: response.headers(),
        });
    });
    await page.goto(preview.origin + "/demo/as?actor=alice");
    await page
      .getByRole("heading", { name: "隔离预览 · Provestx", exact: true })
      .waitFor();
    return { page, context };
  }
  t.after(async () => {
    for (const context of contexts) await context.close();
    await preview.close();
  });
  return {
    preview,
    contexts,
    external,
    errors,
    requests,
    responses,
    expectedCourses: [COURSE],
    sameAccount,
    ...(await sameAccount("primary")),
  };
}

async function api(page, pathname, body) {
  return page.evaluate(
    async ({ pathname, body }) => {
      const response = await fetch(pathname, {
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": window.__csrf,
              },
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                ...body,
              }),
            }),
      });
      return { status: response.status, value: await response.json() };
    },
    { pathname, body },
  );
}

async function completeSyntheticDraft(fixture, actor, status) {
  if (status.state === "staged") {
    const parsed = await fixture.call(actor, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: status.contractVersion,
        intakeId: status.intakeId,
        operationId: randomUUID(),
        expectedRevision: status.revision,
      },
    });
    assert.equal(parsed.status, 200);
    status = await parsed.json();
  }
  assert.equal(status.state, "awaiting_confirmation");
  assert.equal(status.modelJob.state, "queued");
  const operationId = status.modelJob.operationId;
  const generated = await fixture.call(actor, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: status.contractVersion,
      intakeId: status.intakeId,
      operationId,
      expectedRevision: status.revision,
    },
  });
  assert.equal(generated.status, 200);
  status = await generated.json();
  assert.equal(status.modelJob.operationId, operationId);
  assert.equal(status.modelJob.state, "complete");
  return status;
}

async function upload(page) {
  await page.locator("input[type=file]").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "3 · 核对整理草稿", exact: true })
    .waitFor({ timeout: 40000 });
  await page.getByRole("checkbox", { name: "保存待办 1" }).check();
  await page
    .getByLabel("待办标题", { exact: true })
    .fill("SYNTHETIC_CONFLICT_RECOVERY");
  const originalMetadataReady = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/materials/preview" &&
      response.request().method() === "GET",
  );
  await page
    .getByRole("button", { name: "确认归档并添加 1 项待办", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "入库已确认", exact: true })
    .waitFor();
  // Keep the previous ten-second preparation budget across both observations.
  const deadline = Date.now() + 10000;
  let timer, observed, responseDiagnostic, errorBodyReady, errorBodyTimer;
  let diagnosticClosed = false;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const publicErrorCodes = new Set([
    "AUTH_REQUIRED",
    "FORBIDDEN",
    "NOT_FOUND",
    "INVALID_INPUT",
    "REVISION_CONFLICT",
    "IDEMPOTENCY_CONFLICT",
    "UPLOAD_REQUIRED",
    "UNSAFE_OUTPUT",
    "MODEL_DISABLED",
    "RECLAIMED",
    "UNAVAILABLE",
    "SOURCE_UNAVAILABLE",
    "GRADE_UNCERTAIN",
  ]);
  const previewMessages = new Map([
    ["Isolated preview is starting", "preview_starting"],
    ["Isolated preview unavailable", "preview_unavailable"],
    ["隔离预览正在维护，请稍后重试。", "preview_maintenance"],
  ]);
  try {
    await Promise.race([
      (async () => {
        const originalMetadata = await originalMetadataReady;
        const responseUrl = new URL(originalMetadata.url());
        const version = responseUrl.searchParams.get("materialVersionId");
        responseDiagnostic = {
          pathname: responseUrl.pathname,
          materialVersionId: uuidPattern.test(version ?? "") ? version : null,
          method: originalMetadata.request().method(),
          status: originalMetadata.status(),
          contentType: (originalMetadata.headers()["content-type"] ?? "")
            .replace(/[^\x20-\x7e]/g, "")
            .slice(0, 80),
          publicError: null,
          preview503: null,
          errorBodyCapture: "not_required",
        };
        if (
          responseDiagnostic.status === 503 &&
          !diagnosticClosed &&
          Date.now() < deadline
        ) {
          responseDiagnostic.errorBodyCapture = "pending";
          // Read the existing response only. Late bodies cannot extend the
          // original budget or mutate an already-emitted diagnostic.
          errorBodyReady = originalMetadata
            .text()
            .then((body) => {
              if (diagnosticClosed || Date.now() >= deadline) return;
              if (body.length > 1024) {
                responseDiagnostic.errorBodyCapture = "dropped_oversize_body";
                return;
              }
              if (
                responseDiagnostic.contentType
                  .toLowerCase()
                  .startsWith("text/plain")
              ) {
                const category = previewMessages.get(body);
                if (category) {
                  responseDiagnostic.preview503 = category;
                  responseDiagnostic.errorBodyCapture = "captured";
                } else {
                  responseDiagnostic.errorBodyCapture =
                    "dropped_nonpublic_body";
                }
                return;
              }
              if (
                !responseDiagnostic.contentType
                  .toLowerCase()
                  .startsWith("application/json")
              ) {
                responseDiagnostic.errorBodyCapture = "dropped_nonpublic_body";
                return;
              }
              const value = JSON.parse(body);
              const error = value?.error;
              if (
                value?.contractVersion === "unnc-stage2-v1" &&
                publicErrorCodes.has(error?.code) &&
                typeof error?.retryable === "boolean" &&
                typeof error?.requestId === "string" &&
                uuidPattern.test(error.requestId)
              ) {
                responseDiagnostic.publicError = {
                  contractVersion: "unnc-stage2-v1",
                  error: {
                    code: error.code,
                    retryable: error.retryable,
                    requestId: error.requestId,
                  },
                };
                responseDiagnostic.errorBodyCapture = "captured";
              } else {
                responseDiagnostic.errorBodyCapture = "invalid_public_shape";
              }
            })
            .catch(() => {
              if (!diagnosticClosed && Date.now() < deadline)
                responseDiagnostic.errorBodyCapture = "unavailable";
            });
        }
        assert.equal(originalMetadata.status(), 200);
        assert.equal(await originalMetadata.finished(), null);
        observed = await originalMetadata.json();
        assert.ok(observed.personalOriginal, JSON.stringify(observed));
        await originals(page).waitFor({
          timeout: Math.max(1, deadline - Date.now()),
        });
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "Original metadata and UI preparation exceeded the existing ten-second budget",
              ),
            ),
          10000,
        );
      }),
    ]);
  } catch (error) {
    if (errorBodyReady && Date.now() < deadline) {
      await Promise.race([
        errorBodyReady,
        new Promise((resolve) => {
          errorBodyTimer = setTimeout(
            resolve,
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]);
    }
    diagnosticClosed = true;
    clearTimeout(errorBodyTimer);
    if (responseDiagnostic?.errorBodyCapture === "pending")
      responseDiagnostic.errorBodyCapture =
        "unavailable_within_existing_budget";
    const artifact = `/tmp/stage7-material-original-setup-${randomUUID()}.json`;
    const diagnostic = {
      head: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: app,
        encoding: "utf8",
      }).trim(),
      response: responseDiagnostic ?? null,
      errorType: ["AssertionError", "TimeoutError", "Error"].includes(
        error?.name,
      )
        ? error.name
        : "Error",
      expandedTimeout: false,
    };
    fs.writeFileSync(
      artifact,
      JSON.stringify(
        {
          ...diagnostic,
          metadata: observed ?? null,
          syntheticUi: await page
            .locator("body")
            .innerText()
            .catch(() => null),
          error: String(error),
        },
        null,
        2,
      ) + "\n",
    );
    console.log(
      "STAGE7_ORIGINAL_SETUP_DIAGNOSTIC " + JSON.stringify(diagnostic),
    );
    console.log("STAGE7_ORIGINAL_SETUP_FAILURE " + artifact);
    throw error;
  } finally {
    diagnosticClosed = true;
    clearTimeout(errorBodyTimer);
    clearTimeout(timer);
  }
  await withdraw(page).waitFor();
  assert.equal(await withdraw(page).isEnabled(), true);
  const mine = await api(page, "/api/local/v2/materials/mine");
  assert.equal(mine.status, 200);
  assert.equal(mine.value.materials.length, 1);
  return {
    materialVersionId: mine.value.materials[0].materialVersionId,
    originalHref: await originals(page).getAttribute("href"),
  };
}

async function competing(page, action, materialVersionId, expectedRevision) {
  const input = {
    operationId: crypto.randomUUID(),
    materialVersionId,
    expectedRevision,
  };
  const result = await api(page, "/api/local/v2/materials/" + action, input);
  assert.equal(result.status, 200);
  assert.equal(result.value.operationId, input.operationId);
  return result.value;
}

const writes = (view) =>
  view.requests.filter(
    (request) =>
      request.name === "primary" &&
      request.method === "POST" &&
      [
        "/api/local/v2/materials/withdraw",
        "/api/local/v2/materials/restore",
      ].includes(request.path),
  );

async function clickMutation(view, action, button, status) {
  const responseReady = view.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/local/v2/materials/" + action &&
      response.request().method() === "POST",
  );
  await button.click();
  const response = await responseReady;
  assert.equal(response.status(), status);
  const input = JSON.parse(response.request().postData());
  if (status === 409) {
    // The recovery control proves the strict client accepted a definitive
    // nonretryable conflict. CDP can discard streamed fetch response bodies.
    await reconcile(view.page).waitFor();
  } else {
    const committed = await view.preview.fixture.DB.prepare(
      "SELECT receipt FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
    )
      .bind(ALICE, input.operationId)
      .first();
    assert.ok(committed);
    const receipt = JSON.parse(committed.receipt);
    assert.equal(receipt.action, action);
    assert.equal(receipt.material.materialVersionId, input.materialVersionId);
    if (action === "withdraw")
      await originals(view.page).waitFor({ state: "hidden" });
    else
      await panel(view.page)
        .getByRole("status")
        .filter({ hasText: "恢复已确认" })
        .waitFor();
  }
  return input;
}

async function noRejectedCommit(view, input) {
  assert.equal(
    await view.preview.fixture.DB.prepare(
      "SELECT operation_id FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
    )
      .bind(ALICE, input.operationId)
      .first(),
    null,
  );
}

async function reconcileRead(view, materialVersionId) {
  let trusted;
  const pattern = "**" + lifecyclePath(materialVersionId);
  const capture = async (route) => {
    const actual = await route.fetch();
    assert.equal(actual.status(), 200);
    trusted = (await actual.json()).lifecycle;
    await route.fulfill({ response: actual });
  };
  // Forward the actual local-D1 reply and retain it before the browser's
  // streaming reader consumes it; no replacement response data is fabricated.
  await view.context.route(pattern, capture);
  const before = view.requests.length;
  const questionPath =
    "/api/local/v2/materials/initial-questions?materialVersionId=" +
    materialVersionId;
  const isQuestions = (request) =>
    new URL(request.url()).pathname + new URL(request.url()).search ===
      questionPath && request.method() === "GET";
  const questionResponseReady = view.page
    .waitForResponse((response) => isQuestions(response.request()))
    .then((response) => ({ response }));
  const questionFailureReady = view.page
    .waitForEvent("requestfailed", { predicate: isQuestions })
    .then((request) => ({ request }));
  void questionResponseReady.catch(() => {});
  void questionFailureReady.catch(() => {});
  const mineResponseReady = view.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/materials/mine" &&
      response.request().method() === "GET",
  );
  const responseReady = view.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname + new URL(response.url()).search ===
        lifecyclePath(materialVersionId) &&
      response.request().method() === "GET",
  );
  await reconcile(view.page).click();
  const response = await responseReady;
  assert.equal(response.status(), 200);
  const mineResponse = await mineResponseReady;
  assert.equal(mineResponse.status(), 200);
  assert.equal(await mineResponse.finished(), null);
  await panel(view.page)
    .getByRole("status")
    .filter({ hasText: "已核对最新状态" })
    .waitFor();
  await view.page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const reads = view.requests.slice(before);
  assert.deepEqual(
    reads.filter(
      (request) => request.path === lifecyclePath(materialVersionId),
    ),
    [
      {
        name: "primary",
        path: lifecyclePath(materialVersionId),
        method: "GET",
        body: null,
      },
    ],
  );
  const minePath = "/api/local/v2/materials/mine";
  const previewPath =
    "/api/local/v2/materials/preview?materialVersionId=" + materialVersionId;
  console.log(
    "STAGE6_RECONCILE_GETS " +
      JSON.stringify({
        materialVersionId,
        paths: reads.map((request) => ({
          method: request.method,
          path: request.path,
        })),
      }),
  );
  for (const request of reads) {
    assert.equal(request.name, "primary");
    assert.equal(
      request.method,
      "GET",
      "reconciliation must not replace a mutation",
    );
    assert.equal(request.body, null);
    assert.ok(
      [
        lifecyclePath(materialVersionId),
        minePath,
        previewPath,
        questionPath,
      ].includes(request.path),
      "only exact owned lifecycle/library/preview/question-availability GETs are permitted: " +
        request.path,
    );
  }
  assert.equal(reads.filter((request) => request.path === minePath).length, 1);
  const questionReads = reads.filter(
    (request) => request.path === questionPath,
  );
  assert.ok(
    questionReads.length <= 1,
    "only one current owned question-availability GET is permitted",
  );
  const observeQuestionReply = async (phase, action) => {
    // Preserve the page's existing ten-second reply budget. A stalled
    // observation remains a failure; it never certifies a missing denial.
    console.log(
      "STAGE6_QUESTION_REPLY_PHASE " +
        JSON.stringify({ materialVersionId, phase, state: "begin" }),
    );
    let timer;
    try {
      const value = await Promise.race([
        action(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Question reply budget exceeded: " + phase)),
            10000,
          );
        }),
      ]);
      console.log(
        "STAGE6_QUESTION_REPLY_PHASE " +
          JSON.stringify({ materialVersionId, phase, state: "complete" }),
      );
      return value;
    } finally {
      clearTimeout(timer);
    }
  };
  const confirmAbortedQuestionDenied = async (observedCancellation) => {
    // Separate same-owner backend evidence after a cancelled UI read, not a
    // browser retry and not part of the original UI request counter.
    const deniedResponse = await observeQuestionReply(
      "independent_backend_response",
      () =>
        view.preview.fixture.call(
          ALICE,
          "/materials/initial-questions?materialVersionId=" + materialVersionId,
        ),
    );
    assert.equal(deniedResponse.status, 403);
    const denied = await observeQuestionReply(
      "independent_backend_denial_body",
      () => deniedResponse.json(),
    );
    assert.equal(denied.contractVersion, "unnc-stage2-v1");
    assert.deepEqual(Object.keys(denied).sort(), ["contractVersion", "error"]);
    assert.equal(denied.error.code, "SOURCE_UNAVAILABLE");
    console.log(
      "STAGE6_QUESTION_AVAILABILITY " +
        JSON.stringify({
          materialVersionId,
          observedCancellation,
          independentBackendStatus: 403,
          independentBackendCode: denied.error.code,
          browserRetry: false,
        }),
    );
  };
  if (questionReads.length) {
    const observation = await observeQuestionReply(
      "ui_response_or_explicit_abort",
      () => Promise.race([questionResponseReady, questionFailureReady]),
    );
    if (observation.request) {
      assert.equal(
        observation.request.failure()?.errorText,
        "net::ERR_ABORTED",
      );
      await confirmAbortedQuestionDenied("aborted_without_response_or_body");
    } else {
      const response = observation.response;
      assert.equal(
        response.status(),
        403,
        "withdrawn material cannot expose its question body",
      );
      const completion = await observeQuestionReply(
        "ui_response_finished",
        () => response.finished(),
      );
      if (completion) {
        assert.equal(
          response.request().failure()?.errorText,
          "net::ERR_ABORTED",
        );
        await confirmAbortedQuestionDenied("403_response_with_aborted_body");
      } else {
        const denied = await observeQuestionReply("ui_denial_body", () =>
          response.json(),
        );
        assert.equal(denied.contractVersion, "unnc-stage2-v1");
        assert.deepEqual(Object.keys(denied).sort(), [
          "contractVersion",
          "error",
        ]);
        assert.equal(denied.error.code, "SOURCE_UNAVAILABLE");
        console.log(
          "STAGE6_QUESTION_AVAILABILITY " +
            JSON.stringify({
              materialVersionId,
              status: 403,
              code: denied.error.code,
            }),
        );
      }
    }
  }
  assert.ok(
    reads.filter((request) => request.path === previewPath).length <= 1,
  );
  assert.equal(await reconcile(view.page).count(), 0);
  await view.context.unroute(pattern, capture);
  return trusted;
}

async function retained(view) {
  const rows = await view.preview.fixture.DB.prepare(
    "SELECT original_id,owner_id,intake_id,revision,payload FROM material_originals ORDER BY original_id",
  ).all();
  return {
    rows: rows.results,
    objects: [...view.preview.fixture.objects]
      .map(([key, bytes]) => [
        key,
        createHash("sha256").update(bytes).digest("hex"),
      ])
      .sort(([a], [b]) => a.localeCompare(b)),
  };
}

async function invariant(view) {
  assert.deepEqual(view.external, []);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.preview.failures, []);
  assert.equal(view.preview.fixture.sendCount, 0);
  assert.ok(view.responses.length > 0);
  for (const { headers } of view.responses) {
    assert.match(headers["cache-control"], /private.*no-store/);
    assert.match(headers.vary, /Cookie/i);
  }
  const storage = await view.page.evaluate(async () => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    databases: (await indexedDB.databases()).map((database) => database.name),
  }));
  assert.deepEqual(storage.session, []);
  assert.deepEqual(storage.databases, []);
  assert.deepEqual(storage.local.map(([, raw]) => JSON.parse(raw).key).sort(), [
    "courses:catalog",
    "materials:library",
  ]);
  for (const [key, raw] of storage.local) {
    const entry = JSON.parse(raw);
    assert.equal(entry.accountId, ALICE);
    assert.equal(key, `unnc:device-result:v2:${ALICE}:${entry.key}`);
    assert.equal(typeof entry.savedAt, "number");
    assert.doesNotMatch(
      raw,
      /"(?:answer|operationId|csrfToken|password|accessToken|refreshToken|authorization|cookie)"\s*:/i,
    );
    if (entry.key === "courses:catalog")
      assert.deepEqual(
        [...entry.value].sort((a, b) => a.courseId.localeCompare(b.courseId)),
        [...view.expectedCourses].sort((a, b) =>
          a.courseId.localeCompare(b.courseId),
        ),
      );
    else
      for (const item of entry.value) {
        assert.deepEqual(Object.keys(item).sort(), [
          "committedAt",
          "courseId",
          "displayName",
          "filename",
          "materialVersionId",
          "nameRevision",
          "originalId",
          "uploadedAt",
        ]);
        assert.equal(item.filename, "synthetic.pdf");
        assert.equal(item.displayName, "synthetic.pdf");
        assert.equal(item.courseId, COURSE.courseId);
        assert.equal(item.nameRevision, null);
      }
  }
}

test(
  "D1 browser: stale withdraw 409 explicitly reads latest state, then separate user restore uses one new operation",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page);
    const originalState = await retained(view);
    const second = await view.sameAccount("competitor");
    const winner = await competing(
      second.page,
      "withdraw",
      material.materialVersionId,
      null,
    );
    const rejected = await clickMutation(
      view,
      "withdraw",
      withdraw(view.page),
      409,
    );
    assert.equal(rejected.expectedRevision, null);
    assert.equal(await withdraw(view.page).isDisabled(), true);
    assert.equal(
      await panel(view.page)
        .getByRole("button", { name: "继续核对原材料操作", exact: true })
        .count(),
      0,
    );
    await noRejectedCommit(view, rejected);
    const latest = await reconcileRead(view, material.materialVersionId);
    assert.equal(latest.revision, winner.material.revision);
    assert.equal(latest.state, "withdrawn");
    assert.equal(await restore(view.page).isEnabled(), true);
    // An owned withdrawn read hides the stale preview without inventing a
    // successful mutation receipt or changing retained original bytes.
    assert.equal(await originals(view.page).count(), 0);
    assert.equal(await view.page.locator(".material-preview").count(), 0);
    assert.equal(writes(view).length, 1);
    const fresh = await clickMutation(view, "restore", restore(view.page), 200);
    await originals(view.page).waitFor();
    assert.equal(
      await originals(view.page).getAttribute("href"),
      material.originalHref,
    );
    assert.equal(fresh.expectedRevision, latest.revision);
    assert.notEqual(fresh.operationId, rejected.operationId);
    assert.notEqual(fresh.operationId, winner.operationId);
    assert.equal(writes(view).length, 2);
    await noRejectedCommit(view, rejected);
    assert.deepEqual(await retained(view), originalState);
    assert.equal(
      (await api(view.page, lifecyclePath(material.materialVersionId))).value
        .lifecycle.state,
      "active",
    );
    await invariant(view);
  },
);

test(
  "D1 browser: stale restore 409 reconciles the new withdrawn epoch while preserving unrelated trash",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page);
    const f = view.preview.fixture;
    // A second synthetic course keeps the exact fixture PDF and clean proof valid.
    const otherCourseId = crypto.randomUUID();
    const otherCourse = {
      ...COURSE,
      courseId: otherCourseId,
      name: "Synthetic other course",
      code: "SYN2",
    };
    await f.run(
      "INSERT INTO course_catalog VALUES(?,?)",
      otherCourseId,
      JSON.stringify(otherCourse),
    );
    view.expectedCourses.push(otherCourse);
    const staged = await completeSyntheticDraft(
      f,
      ALICE,
      await f.upload(ALICE, textPdf(), "unrelated-synthetic.pdf"),
    );
    const selection = f.confirmation(staged);
    selection.classification.courseId = otherCourseId;
    const confirmed = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: selection,
    });
    assert.equal(confirmed.status, 200);
    const unrelated = await confirmed.json();
    assert.notEqual(unrelated.materialVersionId, material.materialVersionId);
    const second = await view.sameAccount("competitor");
    await competing(second.page, "withdraw", unrelated.materialVersionId, null);
    await clickMutation(view, "withdraw", withdraw(view.page), 200);
    await restore(view.page).first().waitFor();
    assert.equal(await restore(view.page).count(), 2);
    const old = (
      await api(second.page, lifecyclePath(material.materialVersionId))
    ).value.lifecycle;
    const active = await competing(
      second.page,
      "restore",
      material.materialVersionId,
      old.revision,
    );
    const epoch = await competing(
      second.page,
      "withdraw",
      material.materialVersionId,
      active.material.revision,
    );
    const originalState = await retained(view);
    const targetButton = restore(view.page).first();
    const rejected = await clickMutation(view, "restore", targetButton, 409);
    assert.equal(rejected.materialVersionId, material.materialVersionId);
    assert.equal(rejected.expectedRevision, old.revision);
    assert.equal(await targetButton.isDisabled(), true);
    assert.equal(
      await restore(view.page).nth(1).isDisabled(),
      true,
      "the current batch guard pauses all restores until the owned conflict is read back",
    );
    const unrelatedBeforeResponse = await api(
      second.page,
      lifecyclePath(unrelated.materialVersionId),
    );
    assert.equal(unrelatedBeforeResponse.status, 200);
    const unrelatedBefore = unrelatedBeforeResponse.value.lifecycle;
    assert.equal(
      unrelatedBefore.materialVersionId,
      unrelated.materialVersionId,
    );
    assert.equal(unrelatedBefore.state, "withdrawn");
    const beforeRows = await panel(view.page).locator("li").allTextContents();
    const latest = await reconcileRead(view, material.materialVersionId);
    assert.equal(latest.revision, epoch.material.revision);
    assert.notEqual(latest.revision, old.revision);
    assert.equal(await restore(view.page).count(), 2);
    assert.equal(
      (await panel(view.page).locator("li").allTextContents())[1],
      beforeRows[1],
    );
    assert.equal(await restore(view.page).nth(1).isEnabled(), true);
    const unrelatedAfterResponse = await api(
      second.page,
      lifecyclePath(unrelated.materialVersionId),
    );
    assert.equal(unrelatedAfterResponse.status, 200);
    assert.deepEqual(
      unrelatedAfterResponse.value.lifecycle,
      unrelatedBefore,
      "reconciling the rejected material must not mutate the unrelated trash row",
    );
    const fresh = await clickMutation(
      view,
      "restore",
      restore(view.page).first(),
      200,
    );
    assert.equal(fresh.expectedRevision, latest.revision);
    assert.notEqual(fresh.operationId, rejected.operationId);
    assert.equal(
      writes(view).filter((request) => request.path.endsWith("/restore"))
        .length,
      2,
    );
    assert.equal(await restore(view.page).count(), 1);
    const trash = await api(second.page, "/api/local/v2/materials/trash");
    assert.deepEqual(
      trash.value.materials.map((row) => row.materialVersionId),
      [unrelated.materialVersionId],
    );
    await noRejectedCommit(view, rejected);
    assert.deepEqual(await retained(view), originalState);
    await invariant(view);
  },
);

test(
  "D1 browser: conflict read after retention expires disables restore without replacement POST",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page);
    await clickMutation(view, "withdraw", withdraw(view.page), 200);
    await restore(view.page).waitFor();
    const second = await view.sameAccount("competitor");
    const old = (
      await api(second.page, lifecyclePath(material.materialVersionId))
    ).value.lifecycle;
    const active = await competing(
      second.page,
      "restore",
      material.materialVersionId,
      old.revision,
    );
    const epoch = await competing(
      second.page,
      "withdraw",
      material.materialVersionId,
      active.material.revision,
    );
    const rejected = await clickMutation(
      view,
      "restore",
      restore(view.page),
      409,
    );
    const originalState = await retained(view);
    view.preview.fixture.lifecycleClock(epoch.material.retentionUntil);
    const latest = await reconcileRead(view, material.materialVersionId);
    assert.equal(latest.canRestore, false);
    assert.equal(latest.revision, epoch.material.revision);
    assert.equal(await restore(view.page).isDisabled(), true);
    await panel(view.page)
      .getByText(/已超过 30 天保留期，无法恢复/)
      .waitFor();
    assert.equal(writes(view).length, 2);
    await noRejectedCommit(view, rejected);
    assert.deepEqual(await retained(view), originalState);
    await invariant(view);
  },
);

test(
  "D1 browser: verified commit with failed readback stays pending and retries the original operation exactly",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page);
    let failReadback = true;
    await view.context.route(
      "**" + lifecyclePath(material.materialVersionId),
      (route) => {
        if (failReadback) {
          failReadback = false;
          return route.abort("failed");
        }
        return route.continue();
      },
    );
    await withdraw(view.page).click();
    const retry = panel(view.page).getByRole("button", {
      name: "继续核对原材料操作",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(await reconcile(view.page).count(), 0);
    assert.equal(await withdraw(view.page).isDisabled(), true);
    assert.equal(writes(view).length, 1);
    const firstBody = writes(view)[0].body;
    const firstInput = JSON.parse(firstBody);
    assert.ok(
      await view.preview.fixture.DB.prepare(
        "SELECT operation_id FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
      )
        .bind(ALICE, firstInput.operationId)
        .first(),
    );
    await retry.click();
    await restore(view.page).waitFor();
    assert.equal(writes(view).length, 2);
    assert.equal(writes(view)[1].body, firstBody);
    assert.equal(
      (
        await view.preview.fixture.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
        )
          .bind(ALICE, firstInput.operationId)
          .first()
      ).n,
      1,
    );
    await invariant(view);
  },
);

test(
  "D1 browser: explicit conflict recovery shows its confirmed trash row after initial trash reads fail",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t, { failTrash: true });
    const material = await upload(view.page);
    await panel(view.page)
      .getByRole("alert")
      .filter({ hasText: "本人回收站读取未完成" })
      .waitFor();
    const second = await view.sameAccount("competitor");
    const winner = await competing(
      second.page,
      "withdraw",
      material.materialVersionId,
      null,
    );
    const rejected = await clickMutation(
      view,
      "withdraw",
      withdraw(view.page),
      409,
    );
    const latest = await reconcileRead(view, material.materialVersionId);
    assert.equal(latest.revision, winner.material.revision);
    await restore(view.page).waitFor();
    assert.equal(
      await restore(view.page).isDisabled(),
      true,
      "known row stays visible while the current batch guard waits for the full trash list",
    );
    await panel(view.page)
      .getByText("回收站完整列表尚未核对，请刷新重试。", { exact: true })
      .waitFor();
    await panel(view.page)
      .getByText("以下仅显示已核对材料，完整列表请刷新本人回收站。", {
        exact: true,
      })
      .waitFor();
    assert.equal(writes(view).length, 1);
    await noRejectedCommit(view, rejected);
    // Remove only this test's deliberate transport failure. The existing user
    // refresh must read the real owned list before another restore is allowed.
    await view.context.unroute("**/api/local/v2/materials/trash");
    const refreshedTrash = view.page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/materials/trash" &&
        response.request().method() === "GET",
    );
    await panel(view.page)
      .getByRole("button", { name: "刷新本人回收站", exact: true })
      .click();
    const fullTrash = await refreshedTrash;
    assert.equal(fullTrash.status(), 200);
    assert.equal(await fullTrash.finished(), null);
    const realTrash = await fullTrash.json();
    assert.equal(realTrash.contractVersion, "unnc-stage2-v1");
    assert.equal(realTrash.materials.length, 1);
    assert.equal(
      realTrash.materials[0].materialVersionId,
      material.materialVersionId,
    );
    assert.equal(realTrash.materials[0].revision, winner.material.revision);
    await panel(view.page)
      .getByText("回收站完整列表尚未核对，请刷新重试。", { exact: true })
      .waitFor({ state: "hidden" });
    assert.equal(await restore(view.page).isEnabled(), true);
    assert.equal(
      writes(view).length,
      1,
      "a read-only refresh never retries the rejected mutation",
    );
    await noRejectedCommit(view, rejected);
    await invariant(view);
  },
);
