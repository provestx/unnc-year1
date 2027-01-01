import { browserCmaps } from "./pdf-cmaps.mjs";
// Focused real React/Chromium usability checks; loopback synthetic responses only.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { createHash, webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";

const app = path.resolve(import.meta.dirname, "../..");
const phase = process.env.FRONTEND_INTAKE_PHASE ?? "after";
assert.ok(["before", "after"].includes(phase));
const evidence = path.resolve(
  process.env.FRONTEND_INTAKE_EVIDENCE_DIR ??
    path.join(app, "docs/evidence/frontend-usability"),
);
fs.mkdirSync(evidence, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-usability-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const VERSION = "unnc-stage2-v1";
const ID = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  chosenCourse: "99999999-9999-4999-8999-999999999999",
  task: "33333333-3333-4333-8333-333333333333",
  freshTask: "44444444-4444-4444-8444-444444444444",
  intake: "55555555-5555-4555-8555-555555555555",
  secondIntake: "66666666-6666-4666-8666-666666666666",
  receipt: "77777777-7777-4777-8777-777777777777",
  original: "88888888-8888-4888-8888-888888888888",
  material: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
const principal = {
  kind: "account",
  accountId: ID.account,
  dataOwner: ID.account,
  username: "Synthetic_Usability",
  role: "user",
  capabilities: ["own:uploads:write", "own:intake:confirm"],
  grantRevision: "synthetic-grants-1",
};
const exactCourses = [
  {
    courseId: ID.course,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "Synthetic Economics",
    code: "SYNTH101",
    aliases: [],
  },
];
const longEdit = "SYNTHETIC_PRIVATE_LONG_EDIT_".repeat(20);
const results = [];
const states = new Map();
const requests = [];

function status(state = "awaiting_confirmation") {
  const source = [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }];
  return {
    contractVersion: VERSION,
    intakeId: ID.intake,
    revision: "intake-2",
    state,
    attempt: 1,
    receipt: {
      receiptId: ID.receipt,
      intakeId: ID.intake,
      accountId: ID.account,
      serverSha256: "d".repeat(64),
      byteLength: 32,
      originalId: ID.original,
      verifiedAt: "2026-10-13T09:00:00.000Z",
      materialVersionId: state === "committed" ? ID.material : null,
      committedAt: state === "committed" ? "2026-10-13T09:01:00.000Z" : null,
    },
    draft:
      state === "awaiting_confirmation"
        ? {
            revision: "draft-1",
            value: {
              schemaVersion: VERSION,
              classification: {
                courseId: ID.course,
                academicYear: "2026-2027",
                term: "semester_1",
                officialWeek: 3,
                materialType: "lecture",
                title: "Synthetic first material",
                confidence: "medium",
                evidence: structuredClone(source),
              },
              tasks: [
                {
                  draftTaskId: ID.task,
                  title: "Synthetic task",
                  kind: "preparation",
                  deadline: { value: null, basis: "none" },
                  body: "SYNTHETIC_PRIVATE_TASK_BODY",
                  evidence: structuredClone(source),
                },
              ],
              warnings: [],
            },
          }
        : null,
    failure:
      state === "failed" ? { code: "UNAVAILABLE", retryable: true } : null,
    retentionUntil: "2099-10-20T09:00:00.000Z",
  };
}

function foregroundStatus(state) {
  const value = status();
  value.revision = state === "staged" ? "upload-1" : state + "-2";
  value.attempt = state === "staged" ? 0 : state === "queued" ? 1 : 2;
  if (state === "staged") {
    value.state = "staged";
    value.receipt = null;
  } else {
    value.modelJob = {
      operationId: ID.freshTask,
      state,
      revision: value.revision,
      attempt: value.attempt,
    };
    if (state === "unknown")
      value.failure = { code: "UNAVAILABLE", retryable: false };
  }
  if (state !== "complete") value.draft = null;
  return value;
}

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
};
async function matchingReceipt(input) {
  return {
    contractVersion: VERSION,
    saved: true,
    operationId: input.operationId,
    requestHash: Buffer.from(
      await webcrypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(canonical(input))),
      ),
    ).toString("hex"),
    intakeId: input.intakeId,
    intakeRevision: "intake-3",
    materialVersionId: ID.material,
    uploadReceiptId: ID.receipt,
    taskIds: input.tasks.map((task) => task.draftTaskId),
    savedAt: "2026-10-13T09:01:00.000Z",
  };
}

fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import { createRoot } from "react-dom/client";
import { IntakePanel } from ${JSON.stringify(path.join(app, "app/intake/IntakePanel.tsx"))};
window.__receipts = [];
window.__intakeIds = [];
const root = createRoot(document.getElementById("root"));
window.__unmount = () => root.unmount();
const render = () => root.render(<>
  <IntakePanel {...window.__fixture}
    onCommitted={(receipt) => { window.__receipts.push(receipt); document.getElementById("saved-result").textContent = "已保存的资料 · " + receipt.materialVersionId; }}
    onIntakeIdChange={(id) => window.__intakeIds.push(id)}
    onProtectionChange={(value, contents) => { window.__protected = value; window.__protectedContents = contents; }} />
  <p id="saved-result"></p>
</>);
window.__setCourses = (courses) => { window.__fixture.exactCourses = courses; render(); };
render();`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  plugins: [browserCmaps],
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});

function sendJson(response, value, code = 200) {
  response.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
  });
  response.end(JSON.stringify(value));
}
function unavailable(response) {
  sendJson(
    response,
    {
      contractVersion: VERSION,
      error: {
        code: "UNAVAILABLE",
        retryable: true,
        requestId: "synthetic-loss",
      },
    },
    503,
  );
}
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://synthetic.invalid");
  if (["/harness.js", "/harness.css"].includes(url.pathname)) {
    response.writeHead(200, {
      "Content-Type": url.pathname.endsWith(".css")
        ? "text/css"
        : "text/javascript",
    });
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const scenario = new URL(request.headers.referer).pathname.slice(1);
    const fixture = states.get(scenario);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      scenario,
      method: request.method,
      path: url.pathname,
      body,
    });
    if (request.method === "GET") {
      fixture.reads += 1;
      if (
        scenario === "foreground-mismatch" &&
        fixture.current.modelJob?.state === "complete"
      )
        fixture.current.receipt.serverSha256 = "e".repeat(64);
      if (
        (scenario === "poll-recovery" && fixture.reads === 1) ||
        (scenario === "poll-exhausted" && fixture.reads <= 4)
      ) {
        unavailable(response);
        return;
      }
      if (
        ["poll-recovery", "poll-exhausted", "course-before-draft"].includes(
          scenario,
        )
      )
        fixture.current = status();
      if (scenario === "poll-unknown") {
        fixture.current.modelJob.state = "unknown";
        fixture.current.failure = { code: "UNAVAILABLE", retryable: false };
      }
      if (scenario === "lost-confirm" && fixture.current.state === "committed")
        fixture.current.modelJob = {
          operationId: ID.task,
          state: "unknown",
          revision: "model-unknown",
          attempt: 1,
        };
      sendJson(response, fixture.current);
      return;
    }
    const action = url.pathname.split("/").at(-1);
    const sameActionCount = requests.filter(
      (item) =>
        item.scenario === scenario &&
        item.path === url.pathname &&
        item.method === "POST",
    ).length;
    if (action === "upload") {
      if (scenario.startsWith("foreground-")) {
        fixture.current = foregroundStatus("staged");
        sendJson(response, fixture.current, 201);
        return;
      }
      fixture.current = status(
        ["cancelled", "failed"].includes(scenario)
          ? scenario
          : scenario === "lost-resume"
            ? "failed"
            : "awaiting_confirmation",
      );
      if (scenario === "deadline-source") {
        fixture.current.draft.value.tasks[0].deadline = {
          basis: "source",
          value: "2026-10-20T18:00:00+08:00",
        };
        fixture.current.draft.value.tasks[0].evidence = [
          { page: 1, excerpt: "Synthetic deadline 2026-10-20T18:00:00+08:00" },
        ];
      }
      if (
        [
          "poll-recovery",
          "poll-exhausted",
          "poll-unknown",
          "course-before-draft",
          "poll-unmount",
        ].includes(scenario)
      ) {
        fixture.current.draft = null;
        fixture.current.modelJob = {
          operationId: ID.task,
          state: "running",
          revision: "model-1",
          attempt: 1,
        };
      }
      if (sameActionCount > 1) {
        fixture.current.intakeId = ID.secondIntake;
        fixture.current.receipt.intakeId = ID.secondIntake;
      }
      sendJson(response, fixture.current, 201);
    } else if (action === "draft" && scenario.startsWith("foreground-")) {
      const input = JSON.parse(body);
      assert.equal(input.intakeId, ID.intake);
      if (sameActionCount === 1) {
        assert.equal(input.expectedRevision, "upload-1");
        fixture.current = foregroundStatus("queued");
        if (scenario === "foreground-lost-parse") unavailable(response);
        else sendJson(response, fixture.current);
      } else {
        assert.equal(sameActionCount, 2, "Never resend the model operation");
        assert.equal(input.operationId, ID.freshTask);
        assert.equal(input.expectedRevision, "queued-2");
        fixture.current = foregroundStatus(
          scenario === "foreground-unknown" ? "unknown" : "complete",
        );
        if (["foreground-lost-draft", "foreground-mismatch"].includes(scenario))
          unavailable(response);
        else sendJson(response, fixture.current);
      }
    } else if (action === "confirm") {
      const input = JSON.parse(body);
      fixture.current = status("committed");
      if (scenario === "lost-confirm" && sameActionCount === 1)
        unavailable(response);
      else sendJson(response, await matchingReceipt(input));
    } else if (action === "cancel") {
      fixture.current = status("cancelled");
      fixture.current.revision = "cancelled-3";
      if (scenario === "lost-cancel" && sameActionCount === 1)
        unavailable(response);
      else sendJson(response, fixture.current);
    } else if (action === "resume") {
      if (scenario === "lost-resume" && sameActionCount === 1) {
        unavailable(response);
        return;
      }
      fixture.current = status();
      fixture.current.attempt = 2;
      fixture.current.revision = "resumed-4";
      fixture.current.draft.revision = "fresh-draft-2";
      fixture.current.draft.value.tasks[0].draftTaskId = ID.freshTask;
      sendJson(response, fixture.current);
    } else unavailable(response);
    return;
  }
  const scenario = url.pathname.slice(1);
  const initial = scenario.startsWith("foreground-restored-")
    ? foregroundStatus(scenario.split("-").at(-1))
    : scenario === "committed"
      ? status("committed")
      : null;
  states.set(scenario, { current: initial, reads: 0 });
  const fixture = JSON.stringify({
    principal:
      scenario === "foreground-owner"
        ? { ...principal, role: "platform_owner" }
        : principal,
    exactCourses:
      scenario === "catalog-later"
        ? []
        : scenario === "course-before-draft"
          ? [
              ...exactCourses,
              {
                ...exactCourses[0],
                courseId: ID.chosenCourse,
                name: "My chosen course",
                code: "MINE",
              },
            ]
          : exactCourses,
    intakeId: initial?.intakeId,
    csrfToken: "synthetic-csrf",
  }).replaceAll("<", "\\u003c");
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px;font-family:system-ui,sans-serif}#saved-result{overflow-wrap:anywhere}</style></head><body><div id="root"></div><script>window.__fixture=${fixture};</script><script src="/harness.js"></script></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
  const files = [
    "app/intake/IntakePanel.tsx",
    "app/intake/intake.css",
    "tests/browser/frontend-intake-usability.mjs",
    "package-lock.json",
  ];
  fs.writeFileSync(
    path.join(evidence, `intake-${phase}.json`),
    JSON.stringify(
      {
        phase,
        sourceHead: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        sourceState: execFileSync("git", ["status", "--short"], {
          cwd: app,
          encoding: "utf8",
        }),
        runtime: {
          node: process.version,
          chromium: execFileSync(
            process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
            ["--version"],
            { encoding: "utf8" },
          ).trim(),
          playwright: require("playwright/package.json").version,
        },
        fingerprints: Object.fromEntries(
          files.map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
        evidenceLevel:
          "actual React + Chromium with synthetic loopback HTTP; no D1/auth/model claim",
        results,
      },
      null,
      2,
    ) + "\n",
  );
});

async function open(scenario, width = 360) {
  const context = await browser.newContext({
    viewport: { width, height: 800 },
  });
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
  if (scenario.startsWith("foreground-")) page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  if (
    scenario.startsWith("poll-") ||
    scenario.startsWith("foreground-") ||
    scenario === "course-before-draft"
  )
    await page.clock.install();
  await page.goto(origin + "/" + scenario);
  await page.getByRole("heading", { name: "上传资料", exact: true }).waitFor();
  if (scenario === "committed" || scenario.startsWith("foreground-restored-"))
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .waitFor();
  else if (!["new", "catalog-later"].includes(scenario)) {
    await page.locator("input[type=file]").setInputFiles({
      name: "synthetic-first.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    if (scenario === "course-before-draft") {
      assert.equal(
        await page
          .getByRole("button", { name: "上传并读取", exact: true })
          .isDisabled(),
        true,
      );
      await page
        .getByLabel("课程", { exact: true })
        .selectOption(ID.chosenCourse);
    }
    await page.getByRole("button", { name: "上传并读取", exact: true }).click();
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .waitFor();
  }
  return { context, page, external, errors };
}
const nextUpload = (page) =>
  page.getByRole("button", { name: "上传另一份资料", exact: true });
const posts = (scenario, action) =>
  requests.filter(
    (item) =>
      item.scenario === scenario &&
      item.method === "POST" &&
      item.path.endsWith("/" + action),
  );
const viewportState = (page) =>
  page.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
async function record(page, scenario, extra = {}) {
  const screenshot = `intake-${phase}-${scenario}.png`;
  await page.screenshot({
    path: path.join(evidence, screenshot),
    fullPage: true,
  });
  results.push({
    scenario,
    screenshot,
    ...(await viewportState(page)),
    ...extra,
  });
}
async function assertClean({ page, external, errors }) {
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    await page.evaluate(async () => ({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      databases: await indexedDB.databases(),
    })),
    { local: [], session: [], databases: [] },
  );
}

for (const scenario of [
  "foreground-user",
  "foreground-owner",
  "foreground-lost-parse",
  "foreground-lost-draft",
]) {
  test(`${scenario}: one upload automatically advances two authenticated POST phases and unlocks only the matching draft`, async () => {
    const opened = await open(scenario);
    const { page, context } = opened;
    try {
      if (scenario.includes("lost")) {
        await page.getByRole("alert").waitFor();
        await page.clock.runFor(2100);
      }
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      assert.equal(posts(scenario, "upload").length, 1);
      assert.equal(posts(scenario, "draft").length, 2);
      const [parse, draft] = posts(scenario, "draft").map((item) =>
        JSON.parse(item.body),
      );
      assert.notEqual(parse.operationId, draft.operationId);
      assert.equal(parse.expectedRevision, "upload-1");
      assert.equal(draft.operationId, ID.freshTask);
      assert.equal(draft.expectedRevision, "queued-2");
      await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
      await page
        .getByRole("button", { name: "只保存资料", exact: true })
        .click();
      await page.getByText("已确认保存到网站", { exact: true }).waitFor();
      assert.equal(posts(scenario, "confirm").length, 1);
      assert.equal(posts(scenario, "draft").length, 2);
      await assertClean(opened);
      results.push({ scenario, parsePosts: 1, draftPosts: 1, saved: true });
    } finally {
      await context.close();
    }
  });
}

for (const state of ["queued", "running", "unknown"]) {
  test(`restored ${state} is read-only and never establishes a foreground send chain`, async () => {
    const scenario = "foreground-restored-" + state;
    const opened = await open(scenario);
    try {
      await opened.page.clock.runFor(10000);
      assert.ok(states.get(scenario).reads >= 1);
      assert.equal(
        requests.filter(
          (item) => item.scenario === scenario && item.method === "POST",
        ).length,
        0,
      );
      await assertClean(opened);
      results.push({ scenario, sends: 0 });
    } finally {
      await opened.context.close();
    }
  });
}

for (const scenario of ["foreground-unknown", "foreground-mismatch"]) {
  test(`${scenario} never retries the model or unlocks a confirmation`, async () => {
    const opened = await open(scenario);
    const { page, context } = opened;
    try {
      if (scenario === "foreground-mismatch") {
        await page.getByRole("alert").waitFor();
        await page.clock.runFor(2100);
      } else
        await page.getByText("暂时查不到识别结果", { exact: true }).waitFor();
      await page.clock.runFor(60000);
      assert.equal(posts(scenario, "draft").length, 2);
      assert.equal(posts(scenario, "confirm").length, 0);
      assert.equal(
        await page
          .getByRole("button", { name: "只保存资料", exact: true })
          .evaluateAll((buttons) => buttons.some((button) => !button.disabled)),
        false,
      );
      assert.equal(await page.evaluate(() => window.__protected), true);
      await assertClean(opened);
      results.push({ scenario, draftPosts: 1, saved: false });
    } finally {
      await context.close();
    }
  });
}

test("saved receipt offers keyboard continuation and preserves the host result", async () => {
  const opened = await open("saved");
  const { page, context } = opened;
  try {
    await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
    await page.getByRole("button", { name: "只保存资料", exact: true }).click();
    await page.getByText("已确认保存到网站", { exact: true }).waitFor();
    await record(page, "saved", {
      nextUploadButtons: await nextUpload(page).count(),
    });
    if (phase === "before") {
      assert.equal(await nextUpload(page).count(), 0);
      assert.equal(await page.locator("input[type=file]").count(), 0);
    } else {
      await nextUpload(page).focus();
      await page.keyboard.press("Enter");
      await page.locator("input[type=file]").waitFor();
      assert.equal(
        await page
          .locator("input[type=file]")
          .evaluate((input) => input === document.activeElement),
        true,
      );
      assert.equal(await page.evaluate(() => window.__protected), false);
      assert.match(
        await page.locator("#saved-result").innerText(),
        /已保存的资料/,
      );
      await page.locator("input[type=file]").setInputFiles({
        name: "synthetic-second.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      });
      await page
        .getByRole("button", { name: "上传并读取", exact: true })
        .evaluate((button) => {
          button.click();
          button.click();
        });
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      assert.equal(posts("saved", "upload").length, 2);
      assert.deepEqual(await page.evaluate(() => window.__intakeIds), [
        ID.intake,
        ID.secondIntake,
      ]);
      assert.equal(await page.evaluate(() => window.__receipts.length), 1);
      assert.equal(await page.evaluate(() => window.__protected), true);
      await record(page, "second-upload");
      const dimensions = await viewportState(page);
      assert.equal(dimensions.scrollWidth, dimensions.width);
    }
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

for (const terminal of ["cancelled", "failed"]) {
  test(`${terminal} permits a fresh local upload without a mutation`, async () => {
    const opened = await open(terminal, 320);
    const { page, context } = opened;
    try {
      await record(page, terminal, {
        nextUploadButtons: await nextUpload(page).count(),
      });
      if (phase === "before") assert.equal(await nextUpload(page).count(), 0);
      else {
        await nextUpload(page).click();
        await page.locator("input[type=file]").waitFor();
        assert.equal(
          posts(terminal, "cancel").length + posts(terminal, "resume").length,
          0,
        );
        assert.equal(await page.evaluate(() => window.__protected), false);
      }
      await assertClean(opened);
    } finally {
      await context.close();
    }
  });
}

test("cancel/resume keeps the prior edit readable at 360px and builds a fresh editor", async () => {
  const opened = await open("recovery");
  const { page, context } = opened;
  try {
    await page.locator(".intake-task textarea").fill(longEdit);
    await page.getByRole("button", { name: "取消处理", exact: true }).click();
    await page
      .getByRole("button", { name: "重新检查并继续处理", exact: true })
      .waitFor();
    await page.getByText("上一轮编辑副本（只读）", { exact: true }).click();
    await record(page, "retained-edit");
    if (phase === "before")
      assert.ok((await viewportState(page)).scrollWidth > 360);
    else assert.equal((await viewportState(page)).scrollWidth, 360);
    assert.match(
      await page.locator("details pre").innerText(),
      /SYNTHETIC_PRIVATE_LONG_EDIT/,
    );
    await page
      .getByRole("button", { name: "重新检查并继续处理", exact: true })
      .click();
    await page.locator(".intake-task textarea").waitFor();
    assert.equal(
      await page.locator(".intake-task textarea").inputValue(),
      "SYNTHETIC_PRIVATE_TASK_BODY",
    );
    assert.equal(posts("recovery", "cancel").length, 1);
    assert.equal(posts("recovery", "resume").length, 1);
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

test("lost confirmation remains protected after committed status and retries its exact request", async () => {
  const opened = await open("lost-confirm");
  const { page, context } = opened;
  try {
    await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
    await page.getByRole("button", { name: "只保存资料", exact: true }).click();
    await page.getByRole("alert").waitFor();
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .click();
    await page
      .getByText("服务端显示已入库，仍需核对本次回执。", { exact: false })
      .waitFor();
    assert.equal(await nextUpload(page).count(), 0);
    assert.equal(await page.evaluate(() => window.__protected), true);
    await record(page, "unresolved-confirmation");
    await page
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .click();
    await page.getByText("已确认保存到网站", { exact: true }).waitFor();
    assert.equal(
      posts("lost-confirm", "confirm")[0].body,
      posts("lost-confirm", "confirm")[1].body,
    );
    if (phase === "after") assert.equal(await nextUpload(page).count(), 1);
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

for (const action of ["cancel", "resume"]) {
  test(`lost ${action} response cannot discard the operation after a terminal status read`, async () => {
    const opened = await open("lost-" + action);
    const { page, context } = opened;
    try {
      const firstLabel = action === "cancel" ? "取消处理" : "重新检查并继续处理";
      await page.getByRole("button", { name: firstLabel, exact: true }).click();
      await page.getByRole("alert").waitFor();
      await page
        .getByRole("button", { name: "读取最新状态", exact: true })
        .click();
      assert.equal(await nextUpload(page).count(), 0);
      if (phase === "after") {
        assert.equal(await page.evaluate(() => window.__protected), true);
        await page
          .getByRole("button", {
            name: action === "cancel" ? "核对上次取消结果" : "核对上次恢复结果",
            exact: true,
          })
          .click();
        if (action === "cancel") await nextUpload(page).waitFor();
        else await page.getByLabel("资料标题", { exact: true }).waitFor();
        assert.equal(
          posts("lost-" + action, action)[0].body,
          posts("lost-" + action, action)[1].body,
        );
      }
      await record(page, "lost-" + action);
      await assertClean(opened);
    } finally {
      await context.close();
    }
  });
}

test("a restored committed status alone does not offer a receipt-clearing reset", async () => {
  const opened = await open("committed");
  try {
    assert.equal(await nextUpload(opened.page).count(), 0);
    assert.equal(await opened.page.locator(".intake-success").count(), 0);
    await assertClean(opened);
  } finally {
    await opened.context.close();
  }
});

test("course selection precedes recognition and survives a different AI suggestion", async () => {
  const opened = await open("course-before-draft");
  const { page, context } = opened;
  try {
    assert.equal(
      await page.getByLabel("课程", { exact: true }).inputValue(),
      ID.chosenCourse,
    );
    await page.clock.runFor(2000);
    await page.getByLabel("资料标题", { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel("课程", { exact: true }).inputValue(),
      ID.chosenCourse,
    );
    await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
    await page.getByRole("button", { name: "只保存资料", exact: true }).click();
    await page.getByText("已确认保存到网站", { exact: true }).waitFor();
    assert.equal(
      JSON.parse(posts("course-before-draft", "confirm")[0].body).classification
        .courseId,
      ID.chosenCourse,
    );
    assert.equal(posts("course-before-draft", "draft").length, 0);
    await record(page, "course-before-draft");
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

test("unknown results retain course controls without enabling confirmation or model retry", async () => {
  const opened = await open("poll-unknown");
  const { page, context } = opened;
  try {
    await page.clock.runFor(2000);
    await page.getByText("暂时查不到识别结果", { exact: true }).waitFor();
    const courses = page.getByLabel("课程", { exact: true });
    assert.equal(await courses.isEnabled(), true);
    await courses.selectOption("__new__");
    assert.equal(
      await page.getByLabel("课程名称", { exact: true }).isEnabled(),
      true,
    );
    await courses.selectOption(ID.course);
    assert.equal(
      await page
        .getByRole("button", { name: "只保存资料", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "尝试自动整理", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(await nextUpload(page).count(), 0);
    await page.clock.runFor(60000);
    assert.equal(states.get("poll-unknown").reads, 1);
    assert.equal(
      posts("poll-unknown", "draft").length +
        posts("poll-unknown", "confirm").length +
        posts("poll-unknown", "resume").length,
      0,
    );
    await record(page, "unknown-result");
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

test("a later trusted course catalog enables upload without replacing the selected file", async () => {
  const opened = await open("catalog-later");
  const { page, context } = opened;
  try {
    await page.locator("input[type=file]").setInputFiles({
      name: "course.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    const upload = page.getByRole("button", {
      name: "上传并读取",
      exact: true,
    });
    assert.equal(await upload.isDisabled(), true);
    await page.evaluate(
      (courses) => window.__setCourses(courses),
      exactCourses,
    );
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="课程"]').value ===
        "22222222-2222-4222-8222-222222222222",
    );
    assert.equal(await upload.isEnabled(), true);
    assert.equal(
      await page
        .locator("input[type=file]")
        .evaluate((input) => input.files[0].name),
      "course.png",
    );
    assert.equal(
      requests.filter((item) => item.scenario === "catalog-later").length,
      0,
    );
    await upload.click();
    await page.getByLabel("资料标题", { exact: true }).waitFor();
    assert.equal(posts("catalog-later", "upload").length, 1);
    await assertClean(opened);
  } finally {
    await context.close();
  }
});

test("deadline controls on mobile preserve material evidence and show personal-plan basis after editing", async () => {
  const opened = await open("deadline-source", 360);
  const { page } = opened;
  try {
    await page.getByRole("checkbox", { name: "保存待办 1" }).check();
    assert.equal(
      await page.getByLabel("截止日期", { exact: true }).inputValue(),
      "2026-10-20",
    );
    assert.equal(
      await page.getByLabel("截止时间", { exact: true }).inputValue(),
      "18:00",
    );
    await page.getByLabel("截止日期", { exact: true }).fill("2026-10-21");
    await page
      .getByText("依据已变更：课件默认截止 → 自定义截止。", { exact: false })
      .waitFor();
    await page.getByLabel("截止时间", { exact: true }).fill("09:30");
    await page.getByText("时间偏移：UTC+08:00。", { exact: false }).waitFor();
    await page
      .getByRole("button", { name: "保存到课程并添加 1 项待办", exact: true })
      .click();
    await page.getByText("已确认保存到网站", { exact: true }).waitFor();
    const input = JSON.parse(posts("deadline-source", "confirm")[0].body);
    assert.deepEqual(input.tasks[0].deadline, {
      basis: "proposed",
      value: "2026-10-21T09:30:00+08:00",
    });
    assert.equal(
      input.tasks[0].evidence[0].excerpt,
      "Synthetic deadline 2026-10-20T18:00:00+08:00",
    );
    const viewport = await viewportState(page);
    assert.ok(viewport.scrollWidth <= viewport.width);
    await assertClean(opened);
  } finally {
    await opened.context.close();
  }
});

test("unfinished dates and pending confirmation cannot create a save operation; no deadline remains explicit", async () => {
  const opened = await open("deadline-incomplete", 360);
  const { page } = opened;
  try {
    await page.getByRole("checkbox", { name: "保存待办 1" }).check();
    await page.getByLabel("时间类型", { exact: true }).selectOption("proposed");
    const before = await page.evaluate(() =>
      JSON.stringify(window.__protectedContents),
    );
    await page.getByLabel("截止日期", { exact: true }).fill("2026-12-30");
    await page
      .getByText("请补全有效的日期与时间后保存。", { exact: false })
      .waitFor();
    const partial = await page.evaluate(() =>
      JSON.stringify(window.__protectedContents),
    );
    assert.notEqual(partial, before);
    await page.getByLabel("截止日期", { exact: true }).fill("2026-12-31");
    await page.waitForFunction(
      (previous) => JSON.stringify(window.__protectedContents) !== previous,
      partial,
    );
    assert.equal(await page.evaluate(() => window.__protected), true);
    await page
      .getByRole("button", { name: "保存到课程并添加 1 项待办", exact: true })
      .click();
    await page.getByText("待办 1：请选择截止时间", { exact: true }).waitFor();
    assert.equal(posts("deadline-incomplete", "confirm").length, 0);
    await page
      .getByLabel("时间类型", { exact: true })
      .selectOption("needs_confirmation");
    assert.equal(
      await page.getByLabel("截止日期", { exact: true }).isDisabled(),
      true,
    );
    assert.equal(posts("deadline-incomplete", "confirm").length, 0);
    await page.getByLabel("时间类型", { exact: true }).selectOption("none");
    assert.equal(
      await page.getByLabel("截止日期", { exact: true }).isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "保存到课程并添加 1 项待办", exact: true })
      .click();
    await page.getByText("已确认保存到网站", { exact: true }).waitFor();
    assert.deepEqual(
      JSON.parse(posts("deadline-incomplete", "confirm")[0].body).tasks[0]
        .deadline,
      { basis: "none", value: null },
    );
    await assertClean(opened);
  } finally {
    await opened.context.close();
  }
});
