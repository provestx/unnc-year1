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
const evidence = path.join(app, "docs/evidence/frontend-usability");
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
    taskIds: [],
    contributor: {
      accountId: ID.account,
      displayName: "Synthetic_Contributor",
    },
    savedAt: "2026-10-13T09:01:00.000Z",
  };
}

fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import { createRoot } from "react-dom/client";
import { IntakePanel } from ${JSON.stringify(path.join(app, "app/intake/IntakePanel.tsx"))};
window.__receipts = [];
window.__intakeIds = [];
createRoot(document.getElementById("root")).render(<>
  <IntakePanel {...window.__fixture}
    onCommitted={(receipt) => { window.__receipts.push(receipt); document.getElementById("saved-result").textContent = "已保存的资料 · " + receipt.materialVersionId; }}
    onIntakeIdChange={(id) => window.__intakeIds.push(id)}
    onProtectionChange={(value) => { window.__protected = value; }} />
  <p id="saved-result"></p>
</>);`,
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
      fixture.current = status(
        ["cancelled", "failed"].includes(scenario)
          ? scenario
          : scenario === "lost-resume"
            ? "failed"
            : "awaiting_confirmation",
      );
      if (sameActionCount > 1) {
        fixture.current.intakeId = ID.secondIntake;
        fixture.current.receipt.intakeId = ID.secondIntake;
      }
      sendJson(response, fixture.current, 201);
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
  const initial = scenario === "committed" ? status("committed") : null;
  states.set(scenario, { current: initial });
  const fixture = JSON.stringify({
    principal,
    exactCourses,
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
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/" + scenario);
  await page.getByRole("heading", { name: "上传资料", exact: true }).waitFor();
  if (scenario === "committed")
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .waitFor();
  else if (scenario !== "new") {
    await page.locator("input[type=file]").setInputFiles({
      name: "synthetic-first.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\nSYNTHETIC_FIRST_ONLY\n%%EOF"),
    });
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

test("saved receipt offers keyboard continuation and preserves the host result", async () => {
  const opened = await open("saved");
  const { page, context } = opened;
  try {
    await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
    await page
      .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
      .click();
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
        name: "synthetic-second.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.7\nSYNTHETIC_SECOND_ONLY\n%%EOF"),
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
      .getByRole("button", { name: "重新验证并恢复", exact: true })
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
      .getByRole("button", { name: "重新验证并恢复", exact: true })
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
    await page
      .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
      .click();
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
      .getByRole("button", { name: "重试同一次确认", exact: true })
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
      const firstLabel = action === "cancel" ? "取消处理" : "重新验证并恢复";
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
            name: action === "cancel" ? "重试同一次取消" : "重试同一次恢复",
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
