// Isolated real React/Chromium HTTP harness; no Worker, live data or model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-materials-display-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const ID = {
  material: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  otherMaterial: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  receipt: "77777777-7777-4777-8777-777777777777",
  otherReceipt: "66666666-6666-4666-8666-666666666666",
  original: "88888888-8888-4888-8888-888888888888",
  otherOriginal: "99999999-9999-4999-8999-999999999999",
  set: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};
const personalOriginal = {
  materialVersionId: ID.material,
  receiptId: ID.receipt,
  originalId: ID.original,
};
function access(overrides = {}) {
  return {
    materialVersionId: ID.material,
    receiptId: ID.receipt,
    eligible: true,
    reason: "verified_upload",
    cleanState: "ready",
    availablePages: [1, 2],
    initialQuestions: "ready",
    ...overrides,
  };
}
function questionSet(prompt = "SYNTHETIC_VERIFIED_QUESTION", overrides = {}) {
  return {
    setId: ID.set,
    materialVersionId: ID.material,
    revision: "synthetic-1",
    provenance: "existing_verified",
    questions: [
      {
        questionId: "synthetic-q1",
        prompt,
        sources: [{ page: 1, excerptHash: "d".repeat(64) }],
      },
    ],
    ...overrides,
  };
}

fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MaterialPreview } from ${JSON.stringify(path.join(app, "app/materials/material-preview.tsx"))};
const root = createRoot(document.getElementById("root"));
const nativeFetch = window.fetch.bind(window);
window.__fetchCalls = [];
window.__received = {};
window.__aborted = {};
window.fetch = async (input, options = {}) => {
  const pathname = new URL(String(input), location.href).pathname;
  window.__fetchCalls.push({
    pathname, cache: options.cache, credentials: options.credentials,
    method: options.method ?? "GET"
  });
  try {
    const response = await nativeFetch(input, options);
    await response.clone().json();
    window.__received[pathname] = (window.__received[pathname] ?? 0) + 1;
    return response;
  } catch (error) {
    if (options.signal?.aborted)
      window.__aborted[pathname] = (window.__aborted[pathname] ?? 0) + 1;
    throw error;
  }
};
window.__render = (patch) => {
  window.__fixture = { ...window.__fixture, ...patch };
  flushSync(() => root.render(<MaterialPreview {...window.__fixture} />));
};
window.__render({});
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});

const scenarios = new Map();
const requests = [];
const eligibilityPath = "/api/local/v2/materials/eligibility";
const questionPath = "/api/local/v2/materials/initial-questions";
function sendJson(response, value, status = 200) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
  });
  response.end(JSON.stringify(value));
}
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://synthetic.invalid");
  if (url.pathname === "/harness.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end(fs.readFileSync(path.join(temp, "harness.js")));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const scenario = new URL(
      request.headers.referer ?? "http://synthetic.invalid",
    ).pathname.slice(1);
    const fixture = scenarios.get(scenario);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      scenario,
      method: request.method,
      path: url.pathname,
      query: url.search,
      body: Buffer.concat(chunks).toString("utf8"),
      headers: request.headers,
    });
    if (
      fixture &&
      request.method === "POST" &&
      url.pathname === eligibilityPath
    ) {
      if (fixture.eligibilityFailures > 0) {
        fixture.eligibilityFailures--;
        sendJson(response, { error: "SYNTHETIC_UNAVAILABLE" }, 503);
        return;
      }
      sendJson(response, fixture.access);
      return;
    }
    if (fixture && request.method === "GET" && url.pathname === questionPath) {
      const value = structuredClone(fixture.questions);
      fixture.questionStarted?.();
      if (fixture.questionGate) await fixture.questionGate;
      sendJson(response, value);
      return;
    }
    sendJson(response, { error: "SYNTHETIC_FORBIDDEN" }, 403);
    return;
  }
  const fixture = scenarios.get(url.pathname.slice(1));
  if (!fixture) {
    response.writeHead(404);
    response.end();
    return;
  }
  const props = JSON.stringify(fixture.props).replaceAll("<", "\\u003c");
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="root"></div><script>window.__fixture=${props};</script><script src="/harness.js"></script></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

async function settle(page, endpoint = eligibilityPath, count = 1) {
  await page.waitForFunction(
    ({ endpoint, count }) => (window.__received[endpoint] ?? 0) >= count,
    { endpoint, count },
  );
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}
async function open(name, options = {}) {
  const fixture = {
    props: {
      materialVersionId: ID.material,
      csrfToken: "synthetic-owner-csrf",
      contributor: null,
      personalOriginal: null,
      ...options.props,
    },
    access: options.access ?? access(),
    questions: options.questions ?? questionSet(),
    eligibilityFailures: options.eligibilityFailures ?? 0,
  };
  scenarios.set(name, fixture);
  const context = await browser.newContext({ viewport: options.viewport });
  const external = [];
  const errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/" + name);
  await page
    .getByRole("region", { name: "此版本课件预览", exact: true })
    .waitFor();
  await settle(page);
  return { name, fixture, context, page, external, errors };
}
function apiRequests(name) {
  return requests.filter((request) => request.scenario === name);
}
async function assertIsolation(
  view,
  expectedEligibility = 1,
  expectedQuestions = 0,
) {
  const recorded = apiRequests(view.name);
  assert.equal(
    recorded.filter((request) => request.path === eligibilityPath).length,
    expectedEligibility,
  );
  assert.equal(
    recorded.filter((request) => request.path === questionPath).length,
    expectedQuestions,
  );
  assert.ok(
    recorded.every((request) =>
      [eligibilityPath, questionPath].includes(request.path),
    ),
  );
  for (const request of recorded.filter(
    (request) => request.path === eligibilityPath,
  )) {
    assert.equal(request.method, "POST");
    assert.deepEqual(JSON.parse(request.body), {
      contractVersion: "unnc-stage2-v1",
      materialVersionId: ID.material,
    });
    assert.match(request.headers["x-workbench-csrf"], /^synthetic-.+-csrf$/);
  }
  for (const request of recorded.filter(
    (request) => request.path === questionPath,
  )) {
    assert.equal(request.query, "?materialVersionId=" + ID.material);
    assert.equal(request.method, "GET");
  }
  const calls = await view.page.evaluate(() => window.__fetchCalls);
  assert.equal(calls.length, recorded.length);
  assert.ok(
    calls.every(
      (call) => call.cache === "no-store" && call.credentials === "same-origin",
    ),
  );
  const storage = await view.page.evaluate(async () => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    databases: (await indexedDB.databases()).map((database) => database.name),
  }));
  assert.deepEqual(storage, { local: [], session: [], databases: [] });
  assert.deepEqual(view.external, []);
  assert.deepEqual(view.errors, []);
}
const originalLink = (page) =>
  page.locator('a[href^="/api/local/v2/materials/original?originalId="]');
const cleanLinks = (page) => page.getByRole("link", { name: /^净副本/ });
const initialButton = (page) =>
  page.getByRole("button", { name: "查看可靠初始题", exact: true });

async function saveUsabilityEvidence(view, name) {
  const directory = process.env.MATERIAL_PREVIEW_EVIDENCE_DIR;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  const state = await view.page.evaluate(() => ({
    text: document.body.innerText,
    requests: window.__fetchCalls,
    received: window.__received,
    aborted: window.__aborted,
    buttons: [...document.querySelectorAll("button")].map((button) => ({
      text: button.textContent,
      disabled: button.disabled,
    })),
  }));
  fs.writeFileSync(
    path.join(directory, name + ".json"),
    JSON.stringify(state, null, 2) + "\n",
  );
  await view.page.screenshot({
    path: path.join(directory, name + ".png"),
    fullPage: true,
  });
}

test(
  "usability: a temporary eligibility failure can be retried with the keyboard without reloading",
  { timeout: 15000 },
  async () => {
    const view = await open("usability-eligibility-retry", {
      eligibilityFailures: 1,
      props: { personalOriginal },
      viewport: { width: 390, height: 844 },
    });
    try {
      await view.page.getByRole("alert").waitFor();
      await saveUsabilityEvidence(view, "eligibility-error");
      const retry = view.page.getByRole("button", {
        name: "重新读取课件资格",
        exact: true,
      });
      assert.equal(await retry.count(), 1);
      assert.equal(await originalLink(view.page).count(), 0);
      await retry.focus();
      await view.page.keyboard.press("Enter");
      await settle(view.page, eligibilityPath, 2);
      assert.equal(await view.page.getByRole("alert").count(), 0);
      assert.equal(await originalLink(view.page).count(), 1);
      assert.equal(await initialButton(view.page).isEnabled(), true);
      await saveUsabilityEvidence(view, "eligibility-recovered");
      await assertIsolation(view, 2, 0);
    } finally {
      await view.context.close();
    }
  },
);

test(
  "usability: repeated initial question clicks share one request and a pending read is cancelled when the preview changes",
  { timeout: 15000 },
  async () => {
    const view = await open("usability-question-pending", {
      props: { personalOriginal },
      viewport: { width: 390, height: 844 },
    });
    let release;
    view.fixture.questionGate = new Promise((resolve) => {
      release = resolve;
    });
    const started = new Promise((resolve) => {
      view.fixture.questionStarted = resolve;
    });
    try {
      await initialButton(view.page).evaluate((button) => {
        button.click();
        button.click();
      });
      await started;
      await view.page.waitForFunction(
        (endpoint) =>
          window.__fetchCalls.filter((call) => call.pathname === endpoint)
            .length > 0,
        questionPath,
      );
      await saveUsabilityEvidence(view, "questions-pending");
      assert.equal(
        await view.page.evaluate(
          (endpoint) =>
            window.__fetchCalls.filter((call) => call.pathname === endpoint)
              .length,
          questionPath,
        ),
        1,
      );
      assert.equal(await initialButton(view.page).isDisabled(), true);
      await view.page.evaluate(() =>
        window.__render({ personalOriginal: null }),
      );
      await settle(view.page, eligibilityPath, 2);
      await view.page.waitForFunction(
        (endpoint) => window.__aborted[endpoint] === 1,
        questionPath,
      );
      release();
      assert.equal(await view.page.locator(".material-preview ol").count(), 0);
      assert.equal(await initialButton(view.page).isEnabled(), true);
      await saveUsabilityEvidence(view, "questions-cancelled");
      view.fixture.questions = questionSet("SYNTHETIC_VERIFIED_RETRY_QUESTION");
      await initialButton(view.page).focus();
      await view.page.keyboard.press("Enter");
      await view.page
        .getByText("SYNTHETIC_VERIFIED_RETRY_QUESTION", { exact: true })
        .waitFor();
      assert.equal(await initialButton(view.page).isEnabled(), true);
      assert.equal(
        await view.page
          .getByText("SYNTHETIC_VERIFIED_QUESTION", { exact: true })
          .count(),
        0,
      );
      await saveUsabilityEvidence(view, "questions-recovered");
      await assertIsolation(view, 2, 2);
    } finally {
      release();
      await view.context.close();
    }
  },
);

test(
  "the owner's noted original stays preferred before and after verified clean pages",
  { timeout: 25000 },
  async () => {
    for (const [cleanState, availablePages] of [
      ["pending", []],
      ["failed", []],
      ["partial", [2]],
      ["ready", [1, 2]],
    ]) {
      const view = await open("owner-" + cleanState, {
        props: { personalOriginal },
        access: access({
          cleanState,
          availablePages,
          initialQuestions: availablePages.length ? "ready" : "pending",
        }),
      });
      try {
        const original = originalLink(view.page);
        assert.equal(await original.count(), 1);
        assert.equal(
          await original.getAttribute("href"),
          "/api/local/v2/materials/original?originalId=" + ID.original,
        );
        assert.equal(await original.getAttribute("data-preferred"), "true");
        assert.equal(await original.getAttribute("target"), "_blank");
        assert.equal(await original.getAttribute("rel"), "noopener noreferrer");
        assert.equal(
          await cleanLinks(view.page).count(),
          availablePages.length,
        );
        for (const [index, page] of availablePages.entries()) {
          const clean = cleanLinks(view.page).nth(index);
          assert.equal(await clean.getAttribute("data-preferred"), "false");
          assert.equal(
            await clean.getAttribute("href"),
            "/api/local/v2/materials/clean-page?materialVersionId=" +
              ID.material +
              "&page=" +
              page,
          );
        }
        assert.equal(
          await initialButton(view.page).isEnabled(),
          availablePages.length > 0,
        );
        await assertIsolation(view);
      } finally {
        await view.context.close();
      }
    }
  },
);

test(
  "other users only see qualified clean pages; absent uploads, admin and revoked grants expose no original",
  { timeout: 30000 },
  async () => {
    const cases = [
      [
        "other-before",
        access({
          cleanState: "pending",
          availablePages: [],
          initialQuestions: "pending",
        }),
        0,
      ],
      ["other-after", access({ receiptId: ID.otherReceipt }), 2],
      [
        "unqualified",
        access({ eligible: false, receiptId: null, reason: "upload_required" }),
        0,
      ],
      [
        "admin-without-upload",
        access({ eligible: false, receiptId: null, reason: "upload_required" }),
        0,
      ],
      [
        "withdrawn",
        access({ eligible: false, receiptId: null, reason: "reclaimed" }),
        0,
      ],
      ["inconsistent-grant", access({ reason: "upload_required" }), 0],
    ];
    for (const [name, eligibility, expectedPages] of cases) {
      const view = await open(name, {
        props: {
          csrfToken: "synthetic-" + name + "-csrf",
          personalOriginal: undefined,
        },
        access: eligibility,
      });
      try {
        assert.equal(await originalLink(view.page).count(), 0);
        assert.equal(await cleanLinks(view.page).count(), expectedPages);
        assert.equal(
          await initialButton(view.page).isEnabled(),
          expectedPages > 0,
        );
        if (expectedPages)
          assert.equal(
            await cleanLinks(view.page).first().getAttribute("data-preferred"),
            "true",
          );
        await assertIsolation(view);
      } finally {
        await view.context.close();
      }
    }
  },
);

test(
  "a mismatched or malformed personal descriptor never creates a private original URL",
  { timeout: 25000 },
  async () => {
    const cases = [
      [
        "descriptor-version",
        { ...personalOriginal, materialVersionId: ID.otherMaterial },
        access(),
        2,
      ],
      [
        "descriptor-receipt",
        { ...personalOriginal, receiptId: ID.otherReceipt },
        access(),
        2,
      ],
      [
        "descriptor-original",
        { ...personalOriginal, originalId: "javascript:synthetic" },
        access(),
        2,
      ],
      [
        "descriptor-extra",
        { ...personalOriginal, owner: "synthetic-admin" },
        access(),
        2,
      ],
      [
        "eligibility-version",
        personalOriginal,
        access({ materialVersionId: ID.otherMaterial }),
        0,
      ],
    ];
    for (const [name, descriptor, eligibility, expectedPages] of cases) {
      const view = await open(name, {
        props: { personalOriginal: descriptor },
        access: eligibility,
      });
      try {
        assert.equal(await originalLink(view.page).count(), 0);
        assert.equal(
          await view.page.locator('a[href*="originalId="]').count(),
          0,
        );
        assert.equal(await cleanLinks(view.page).count(), expectedPages);
        await assertIsolation(view);
      } finally {
        await view.context.close();
      }
    }
  },
);

test(
  "descriptor and account changes clear loaded questions and recheck the same material without storage",
  { timeout: 20000 },
  async () => {
    const oldPrompt = "SYNTHETIC_OWNER_QUESTION";
    const newPrompt = "SYNTHETIC_OTHER_QUESTION";
    const view = await open("switch-loaded", {
      props: { personalOriginal },
      questions: questionSet(oldPrompt),
    });
    try {
      await initialButton(view.page).click();
      await view.page.getByText(oldPrompt, { exact: true }).waitFor();
      await view.page.evaluate(
        (descriptor) => window.__render({ personalOriginal: descriptor }),
        { ...personalOriginal, originalId: ID.otherOriginal },
      );
      assert.equal(
        await view.page.getByText(oldPrompt, { exact: true }).count(),
        0,
      );
      await settle(view.page, eligibilityPath, 2);
      assert.equal(
        await originalLink(view.page).getAttribute("href"),
        "/api/local/v2/materials/original?originalId=" + ID.otherOriginal,
      );

      view.fixture.access = access({ receiptId: ID.otherReceipt });
      view.fixture.questions = questionSet(newPrompt, {
        provenance: "generated_verified",
      });
      await view.page.evaluate(() =>
        window.__render({
          csrfToken: "synthetic-other-csrf",
          personalOriginal: null,
        }),
      );
      await settle(view.page, eligibilityPath, 3);
      assert.equal(await originalLink(view.page).count(), 0);
      assert.equal(await cleanLinks(view.page).count(), 2);
      await initialButton(view.page).click();
      await view.page.getByText(newPrompt, { exact: true }).waitFor();

      view.fixture.access = access({
        eligible: false,
        receiptId: null,
        reason: "reclaimed",
      });
      await view.page.evaluate(() =>
        window.__render({ csrfToken: "synthetic-withdrawn-csrf" }),
      );
      assert.equal(
        await view.page.getByText(newPrompt, { exact: true }).count(),
        0,
      );
      await settle(view.page, eligibilityPath, 4);
      assert.equal(await cleanLinks(view.page).count(), 0);
      assert.equal(await initialButton(view.page).isDisabled(), true);
      assert.deepEqual(
        apiRequests(view.name)
          .filter((request) => request.path === eligibilityPath)
          .map((request) => request.headers["x-workbench-csrf"]),
        [
          "synthetic-owner-csrf",
          "synthetic-owner-csrf",
          "synthetic-other-csrf",
          "synthetic-withdrawn-csrf",
        ],
      );
      await assertIsolation(view, 4, 2);
    } finally {
      await view.context.close();
    }
  },
);

test(
  "initial question responses must match this version and contain validated provenance and sources",
  { timeout: 20000 },
  async () => {
    const secret = "SYNTHETIC_UNVALIDATED_QUESTION_MUST_NOT_DISPLAY";
    const cases = [
      [
        "question-version",
        questionSet(secret, { materialVersionId: ID.otherMaterial }),
      ],
      [
        "question-provenance",
        questionSet(secret, { provenance: "not_verified" }),
      ],
      [
        "question-source",
        questionSet(secret, {
          questions: [
            { questionId: "synthetic-q1", prompt: secret, sources: [] },
          ],
        }),
      ],
    ];
    for (const [name, questions] of cases) {
      const view = await open(name, { questions });
      try {
        await initialButton(view.page).click();
        await view.page.getByRole("alert").waitFor();
        assert.equal(
          await view.page.getByRole("alert").textContent(),
          "初始题读取未完成，当前没有可显示的验证题集。",
        );
        assert.equal(
          (await view.page.locator("body").textContent()).includes(secret),
          false,
        );
        assert.equal(
          await view.page.locator(".material-preview ol").count(),
          0,
        );
        await assertIsolation(view, 1, 1);
      } finally {
        await view.context.close();
      }
    }
  },
);

test(
  "an in-flight question response cannot enter a replacement descriptor or account session",
  { timeout: 20000 },
  async () => {
    for (const kind of ["descriptor", "account"]) {
      const stale = "SYNTHETIC_OLD_SESSION_QUESTION_" + kind;
      const view = await open("switch-inflight-" + kind, {
        props: { personalOriginal },
        questions: questionSet(stale),
      });
      let release;
      view.fixture.questionGate = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise((resolve) => {
        view.fixture.questionStarted = resolve;
      });
      try {
        await initialButton(view.page).click();
        await started;
        if (kind === "account")
          view.fixture.access = access({
            eligible: false,
            receiptId: null,
            reason: "upload_required",
          });
        await view.page.evaluate(
          (kind) =>
            window.__render(
              kind === "descriptor"
                ? {
                    personalOriginal: {
                      ...window.__fixture.personalOriginal,
                      originalId: "99999999-9999-4999-8999-999999999999",
                    },
                  }
                : {
                    csrfToken: "synthetic-next-account-csrf",
                    personalOriginal: null,
                  },
            ),
          kind,
        );
        await settle(view.page, eligibilityPath, 2);
        release();
        await view.page.waitForFunction(
          (endpoint) => window.__aborted[endpoint] === 1,
          questionPath,
        );
        assert.equal(
          (await view.page.locator("body").textContent()).includes(stale),
          false,
        );
        assert.equal(
          await view.page.locator(".material-preview ol").count(),
          0,
        );
        assert.equal(
          await originalLink(view.page).count(),
          kind === "descriptor" ? 1 : 0,
        );
        assert.equal(
          await initialButton(view.page).isEnabled(),
          kind === "descriptor",
        );
        await assertIsolation(view, 2, 1);
      } finally {
        release();
        await view.context.close();
      }
    }
  },
);
