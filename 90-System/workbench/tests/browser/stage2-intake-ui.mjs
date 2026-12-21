import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Isolated React browser harness. No Worker, live account, storage or model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { webcrypto } from "node:crypto";

const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-ui-"));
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
  intake: "55555555-5555-4555-8555-555555555555",
  uploadReceipt: "77777777-7777-4777-8777-777777777777",
  original: "88888888-8888-4888-8888-888888888888",
  firstContributor: "99999999-9999-4999-8999-999999999999",
  material: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  savedTask: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const invalidSecret = "UNVALIDATED_SYNTHETIC_DRAFT_MUST_NOT_DISPLAY";
const contributorName = "First_<img src=x onerror=window.__injected=true>";
const exactCourses = [
  {
    courseId: ID.course,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "Synthetic Economics",
    code: "SYNTH101",
    aliases: [{ source: "display", value: "Synthetic" }],
  },
];
const accountPrincipal = {
  kind: "account",
  accountId: ID.account,
  dataOwner: ID.account,
  username: "Synthetic_1",
  role: "user",
  capabilities: ["own:uploads:write", "own:intake:confirm"],
  grantRevision: "synthetic-grants-1",
};

function fixtureStatus() {
  const evidence = [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }];
  return {
    contractVersion: VERSION,
    intakeId: ID.intake,
    revision: "intake-2",
    state: "awaiting_confirmation",
    attempt: 1,
    receipt: {
      receiptId: ID.uploadReceipt,
      intakeId: ID.intake,
      accountId: ID.account,
      serverSha256: "d".repeat(64),
      byteLength: 32,
      originalId: ID.original,
      verifiedAt: "2026-10-12T09:00:00.000Z",
      materialVersionId: null,
      committedAt: null,
    },
    draft: {
      revision: "draft-1",
      value: {
        schemaVersion: VERSION,
        classification: {
          courseId: ID.course,
          academicYear: "2026-2027",
          term: "semester_1",
          officialWeek: 3,
          materialType: "lecture",
          title: "Synthetic restored title",
          confidence: "medium",
          evidence: structuredClone(evidence),
        },
        tasks: [
          {
            draftTaskId: ID.task,
            title: "Synthetic task",
            kind: "preparation",
            deadline: { value: null, basis: "none" },
            body: "SYNTHETIC_PRIVATE_TASK_BODY",
            evidence: structuredClone(evidence),
          },
        ],
        warnings: [],
      },
    },
    failure: null,
    retentionUntil: "2026-10-19T09:00:00.000Z",
  };
}

async function hashBody(value) {
  const canonical = (item) => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, canonical(item[key])]),
      );
    }
    return item;
  };
  return Buffer.from(
    await webcrypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(canonical(value))),
    ),
  ).toString("hex");
}

async function matchingReceipt(input) {
  return {
    contractVersion: VERSION,
    saved: true,
    operationId: input.operationId,
    requestHash: await hashBody(input),
    intakeId: input.intakeId,
    intakeRevision: "intake-3",
    materialVersionId: ID.material,
    uploadReceiptId: ID.uploadReceipt,
    taskIds: input.tasks.map(() => ID.savedTask),
    savedAt: "2026-10-12T09:01:00.000Z",
  };
}

function uploadPdf(count = 9, text = "", unsafe = false) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${unsafe ? "/OpenAction << /S /JavaScript /JS (globalThis.__pdfExecuted = true;) >>" : ""} >>`,
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${count} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let i = 0; i < count; i++) {
    const content = text
      ? `BT /F1 12 Tf 10 40 Td (${text}) Tj ET`
      : "0.2 0.4 0.8 rg 10 10 30 30 re f";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 80] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    );
  }
  let source = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(source);
    source += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    source +
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(source)}\n%%EOF\n`,
  );
}

fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { IntakePanel } from ${JSON.stringify(path.join(app, "app/intake/IntakePanel.tsx"))};
window.__receipts = [];
const root = createRoot(document.getElementById("root"));
window.__unmount = () => root.unmount();
const render = () => root.render(
  <IntakePanel {...window.__fixture}
    onCommitted={(receipt) => window.__receipts.push(receipt)}
    onProtectionChange={(value) => { window.__protected = value; }} />
);
window.__setCourses = (courses) => { window.__fixture.exactCourses = courses; render(); };
render();
`,
);
await build({
  plugins: [
    {
      name: "pdfjs-cmaps",
      setup(build) {
        const plugin = pdfjsCmapsPlugin();
        build.onResolve({ filter: /pdfjs-cmaps$/ }, () => ({
          path: "pdfjs-cmaps",
          namespace: "cmaps",
        }));
        build.onLoad({ filter: /.*/, namespace: "cmaps" }, () => ({
          contents: plugin.load(plugin.resolveId("./pdfjs-cmaps")),
        }));
      },
    },
  ],
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});

const requests = [];
const pollReads = new Map();
const storedReceipts = new Map();
let lostFirstResponse = false;
let pendingExpiredFirst = false;
function sendJson(response, value, status = 200) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
  });
  response.end(JSON.stringify(value));
}
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://synthetic.invalid");
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    response.writeHead(200, {
      "Content-Type": url.pathname.endsWith(".css")
        ? "text/css"
        : "text/javascript",
    });
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const scenario = new URL(
      request.headers.referer ?? "http://synthetic.invalid",
    ).pathname.slice(1);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      scenario,
      method: request.method,
      path: url.pathname,
      query: url.search,
      body,
      headers: request.headers,
    });
    if (
      request.method === "GET" &&
      url.pathname === "/api/local/v2/intake/status"
    ) {
      const status = fixtureStatus();
      if (scenario === "facts-just-expired") status.retentionExpired = false;
      if (scenario === "facts-failed-expired") {
        status.retentionExpired = true;
        status.state = "failed";
        status.draft = null;
        status.failure = { code: "INVALID_INPUT", retryable: false };
        status.modelJob = {
          operationId: ID.task,
          state: "failed",
          revision: "model-1",
          attempt: 1,
        };
      }
      if (scenario === "facts-unknown-expired") {
        status.retentionExpired = true;
        status.draft = null;
        status.failure = { code: "UNAVAILABLE", retryable: false };
        status.modelJob = {
          operationId: ID.task,
          state: "unknown",
          revision: "model-1",
          attempt: 1,
        };
      }
      if (
        ["facts-expired-draft", "facts-expired-draft-compact"].includes(
          scenario,
        )
      ) {
        status.retentionExpired = true;
        status.modelJob = {
          operationId: ID.task,
          state: "complete",
          revision: "model-1",
          attempt: 1,
        };
      }
      if (scenario === "facts-pending-expired" && pendingExpiredFirst)
        status.retentionExpired = true;
      if (
        [
          "manual-failed",
          "ppt-failed",
          "facts-review",
          "facts-no-course",
          "facts-expired",
        ].includes(scenario)
      ) {
        status.draft = null;
        status.failure = { code: "INVALID_INPUT", retryable: false };
        if (scenario === "ppt-failed") {
          status.failure.code = "UNAVAILABLE";
          status.document = {
            mediaType:
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            sourceUnit: "slide",
            unitCount: 3,
          };
        }
        status.modelJob = {
          operationId: ID.task,
          state: "failed",
          revision: "model-1",
          attempt: 1,
        };
        if (
          ["facts-review", "facts-no-course", "facts-expired"].includes(
            scenario,
          )
        ) {
          status.failureDiagnostic = "source_characters";
          if (scenario === "facts-expired") status.retentionExpired = true;
          status.coverage = {
            totalPages: 9,
            textLayerEmptyPages: 2,
            visualPagesProvided: 8,
          };
        }
      }
      if (scenario.startsWith("poll-")) {
        const count = (pollReads.get(scenario) ?? 0) + 1;
        pollReads.set(scenario, count);
        if (
          (scenario === "poll-recovery" && count === 2) ||
          (scenario === "poll-exhausted" && count > 1 && count <= 5)
        ) {
          sendJson(
            response,
            {
              contractVersion: VERSION,
              error: {
                code: "UNAVAILABLE",
                retryable: true,
                requestId: "synthetic-read-loss",
              },
            },
            503,
          );
          return;
        }
        if (
          count === 1 ||
          scenario === "poll-unknown" ||
          scenario === "poll-unmount"
        ) {
          status.draft = null;
          status.modelJob = {
            operationId: ID.task,
            state: count > 1 ? "unknown" : "running",
            revision: "model-1",
            attempt: 1,
          };
          if (count > 1)
            status.failure = { code: "UNAVAILABLE", retryable: false };
        }
      }
      if (["new-course", "course-pending"].includes(scenario)) {
        status.draft.value.classification.courseId = null;
        status.draft.value.classification.courseSuggestion = {
          name: "Suggested Mathematics",
          code: "MATH",
        };
        if (scenario === "course-pending") {
          const revision = requests.filter(
            (item) => item.scenario === scenario && item.method === "GET",
          ).length;
          status.revision = `intake-${revision}`;
          status.draft.revision = `draft-${revision}`;
        }
      }
      if (scenario === "invalid") {
        status.draft.value.classification.title = invalidSecret;
        status.draft.value.ownerId = ID.firstContributor;
      }
      if (scenario === "lost" && lostFirstResponse) {
        status.state = "committed";
        status.receipt.materialVersionId = ID.material;
        status.receipt.committedAt = "2026-10-12T09:01:00.000Z";
        status.draft = null;
        status.modelJob = {
          operationId: ID.task,
          state: "unknown",
          revision: "model-unknown",
          attempt: 1,
        };
      }
      sendJson(response, status);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/local/v2/courses") {
      const input = JSON.parse(body);
      if (
        scenario === "course-pending" &&
        requests.filter(
          (item) => item.scenario === scenario && item.path === url.pathname,
        ).length === 1
      ) {
        sendJson(
          response,
          {
            contractVersion: VERSION,
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-lost-course",
            },
          },
          503,
        );
        return;
      }
      sendJson(response, {
        contractVersion: VERSION,
        course: {
          courseId: ID.course,
          name: input.name,
          code: input.code ?? "",
          academicYear: input.academicYear,
          term: input.term,
          aliases: [],
        },
      });
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/local/v2/intake/upload"
    ) {
      const form = await new Response(Buffer.concat(chunks), {
        headers: { "Content-Type": request.headers["content-type"] },
      }).formData();
      requests.at(-1).upload = await Promise.all(
        Array.from(form.entries(), async ([key, value]) =>
          typeof value === "string"
            ? [key, value]
            : [
                key,
                {
                  name: value.name,
                  type: value.type,
                  bytes: Buffer.from(await value.arrayBuffer()),
                },
              ],
        ),
      );
      if (
        scenario === "upload-scanned-lost" &&
        requests.filter((r) => r.scenario === scenario).length === 1
      ) {
        // The synthetic server accepted the group but lost its acknowledgment;
        // a stable 503 avoids Chromium silently retrying a broken connection.
        sendJson(
          response,
          {
            contractVersion: VERSION,
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-lost-upload",
            },
          },
          503,
        );
        return;
      }
      const status = fixtureStatus();
      const scanned = scenario.startsWith("upload-scanned");
      status.document = {
        mediaType: "application/pdf",
        sourceUnit: "page",
        unitCount: scanned ? 9 : 1,
        ...(scanned ? { visualPageCount: 8 } : {}),
      };
      sendJson(response, status, 201);
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/local/v2/intake/confirm"
    ) {
      const input = JSON.parse(body);
      if (scenario === "facts-just-expired") {
        sendJson(
          response,
          {
            contractVersion: VERSION,
            error: {
              code: "RECLAIMED",
              retryable: false,
              requestId: "synthetic-expired",
            },
          },
          409,
        );
        return;
      }
      const key = scenario + ":" + input.operationId;
      if (!storedReceipts.has(key))
        storedReceipts.set(key, await matchingReceipt(input));
      if (
        (scenario === "lost" && !lostFirstResponse) ||
        (scenario === "facts-pending-expired" && !pendingExpiredFirst)
      ) {
        if (scenario === "lost") lostFirstResponse = true;
        else pendingExpiredFirst = true;
        // The synthetic server has recorded a commit, but cannot deliver the
        // matching receipt. A stable 503 avoids Chromium transport auto-retry.
        sendJson(
          response,
          {
            contractVersion: VERSION,
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-lost-receipt",
            },
          },
          503,
        );
        return;
      }
      sendJson(response, storedReceipts.get(key));
      return;
    }
    sendJson(
      response,
      {
        contractVersion: VERSION,
        error: {
          code: "FORBIDDEN",
          retryable: false,
          requestId: "synthetic-denied",
        },
      },
      403,
    );
    return;
  }
  if (
    ![
      "new-course",
      "course-pending",
      "upload-new-course",
      "poll-recovery",
      "poll-unknown",
      "poll-exhausted",
      "poll-unmount",
      "restore",
      "manual-failed",
      "ppt-failed",
      "facts-review",
      "facts-no-course",
      "facts-expired",
      "facts-pending-expired",
      "facts-just-expired",
      "facts-expired-draft",
      "facts-expired-draft-compact",
      "facts-failed-expired",
      "facts-unknown-expired",
      "invalid",
      "preview",
      "legacy",
      "lost",
      "upload-scanned",
      "upload-scanned-lost",
      "upload-text",
      "upload-unsafe",
    ].includes(url.pathname.slice(1))
  ) {
    response.writeHead(404);
    response.end();
    return;
  }
  const principal =
    url.pathname === "/preview"
      ? {
          kind: "preview",
          accountId: null,
          dataOwner: null,
          username: "preview",
          role: "preview",
          capabilities: [],
          grantRevision: null,
        }
      : url.pathname === "/legacy"
        ? {
            kind: "legacy_admin",
            accountId: null,
            dataOwner: "legacy:admin",
            username: "admin",
            role: "legacy_admin",
            capabilities: [],
            grantRevision: null,
          }
        : accountPrincipal;
  const fixture = JSON.stringify({
    storedSummary:
      url.pathname === "/ppt-failed"
        ? {
            accountId: ID.account,
            intakeId: ID.intake,
            courseId: ID.course,
            courseName: "Synthetic Economics",
            filename: "合成课件.pptx",
            generateExercises: true,
            state: "failed",
          }
        : undefined,
    principal,
    exactCourses:
      url.pathname === "/facts-no-course"
        ? [
            {
              ...exactCourses[0],
              courseId: ID.firstContributor,
              name: "Available replacement",
              code: "NEW",
            },
          ]
        : ["/new-course", "/course-pending", "/upload-new-course"].includes(
              url.pathname,
            )
          ? []
          : exactCourses,
    intakeId:
      url.pathname.startsWith("/upload-") ||
      ["/preview", "/legacy"].includes(url.pathname)
        ? null
        : ID.intake,
    csrfToken: "synthetic-csrf",
    compactReview: [
      "/manual-failed",
      "/ppt-failed",
      "/facts-review",
      "/facts-no-course",
      "/facts-expired",
      "/facts-expired-draft-compact",
    ].includes(url.pathname),
    recoveryOnly: url.pathname === "/facts-no-course",
    reviewCourseId: url.pathname === "/facts-no-course" ? ID.course : undefined,
  }).replaceAll("<", "\\u003c");
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script>window.__fixture=${fixture};</script><script src="/harness.js"></script></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ??
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
    "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

async function open(scenario) {
  const context = await browser.newContext();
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
  if (scenario.startsWith("poll-")) await page.clock.install();
  await page.goto(origin + "/" + scenario);
  if (scenario === "invalid")
    await page.locator(".intake-stored-loading").getByRole("alert").waitFor();
  else if (
    [
      "manual-failed",
      "ppt-failed",
      "facts-review",
      "facts-no-course",
      "facts-expired",
      "facts-expired-draft-compact",
    ].includes(scenario)
  )
    await page.getByLabel("资料标题", { exact: true }).waitFor();
  else
    await page
      .getByRole("heading", { name: "上传资料", exact: true })
      .waitFor();
  return { context, page, external, errors };
}

async function assertPrivateStorage(page) {
  const state = await page.evaluate(async () => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    databases: (await indexedDB.databases()).map((database) => database.name),
  }));
  assert.deepEqual(state, { local: [], session: [], databases: [] });
}

test(
  "upload notice names the selected OpenAI provider",
  { timeout: 15000 },
  async () => {
    const { context, page, external, errors } = await open("upload-text");
    try {
      await page.route("**/auth/me", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ modelProvider: "OpenAI" }),
        }),
      );
      await page.reload();
      await page
        .getByText("交由 OpenAI 识别并生成题目。内容仅本人可见，管理员查看会留记录。", {
          exact: true,
        })
        .waitFor();
      await page.getByText("文件限制与隐私", { exact: true }).click();
      await page
        .getByText(/图片和扫描版 PDF 的识别可能因配置暂不可用，原件仍会保留/)
        .waitFor();
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

test("failed PPTX suggests an editable title without submitting automatically", async () => {
  const { context, page, errors } = await open("ppt-failed");
  try {
    const title = page.getByLabel("资料标题", { exact: true });
    assert.equal(await title.inputValue(), "合成课件");
    await page.getByText("识别失败，原件待确认归档", { exact: true }).waitFor();
    const confirm = page.getByRole("button", { name: "确认归档", exact: true });
    assert.equal(await confirm.isEnabled(), true);
    await title.fill("");
    assert.equal(await confirm.isDisabled(), true);
    await title.fill("核对后课件");
    await confirm.click();
    await page.waitForFunction(() => window.__receipts.length === 1);
    const posts = requests.filter(
      (r) => r.scenario === "ppt-failed" && r.method === "POST",
    );
    assert.equal(posts.length, 1);
    assert.equal(JSON.parse(posts[0].body).classification.title, "核对后课件");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test(
  "a failed automatic draft can be manually archived after entering a title",
  { timeout: 15000 },
  async () => {
    for (const width of [375, 390, 1280]) {
      const { context, page, external, errors } = await open("manual-failed");
      try {
        await page.setViewportSize({ width, height: 900 });
        const title = page.getByLabel("资料标题", { exact: true });
        await title.waitFor();
        const confirm = page.getByRole("button", {
          name: "确认归档",
          exact: true,
        });
        assert.equal(await confirm.isDisabled(), true);
        await page.getByText("先填写资料标题。", { exact: true }).waitFor();
        await page
          .getByText(
            "自动草稿暂不可用。暂存有效时可填写标题保存原件，本次不会生成练习题或待办。",
            { exact: true },
          )
          .waitFor();
        await title.fill("   ");
        assert.equal(await confirm.isDisabled(), true);
        await title.fill(`Synthetic material ${width}`);
        assert.equal(await confirm.isEnabled(), true);
        const before = requests.filter(
          (r) => r.scenario === "manual-failed" && r.method === "POST",
        ).length;
        await confirm.click();
        await page.waitForFunction(() => window.__receipts.length === 1);
        const posts = requests
          .filter((r) => r.scenario === "manual-failed" && r.method === "POST")
          .slice(before);
        assert.equal(posts.length, 1);
        assert.equal(posts[0].path, "/api/local/v2/intake/confirm");
        const input = JSON.parse(posts[0].body);
        assert.equal(input.classification.title, `Synthetic material ${width}`);
        assert.deepEqual(input.tasks, []);
        assert.deepEqual(input.classification.evidence, []);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  },
);

for (const [scenario, count, text, images] of [
  ["upload-scanned", 9, "", 8],
  ["upload-text", 1, "Safe synthetic text", 0],
]) {
  test(
    `${scenario} preserves one private PDF upload and only the first eight rendered PNGs`,
    { timeout: 15000 },
    async (t) => {
      let phase = "open";
      let errors = [];
      const consoleErrors = [];
      const progress = () => ({
        scenario,
        phase,
        posts: requests.filter(
          (request) =>
            request.scenario === scenario && request.method === "POST",
        ).length,
        errors,
        consoleErrors,
      });
      const aborted = () =>
        t.diagnostic("INTAKE_UI_PROGRESS " + JSON.stringify(progress()));
      t.signal.addEventListener("abort", aborted, { once: true });
      t.after(() => t.signal.removeEventListener("abort", aborted));
      const opened = await open(scenario);
      const { context, page, external } = opened;
      errors = opened.errors;
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
      });
      const bytes = uploadPdf(count, text);
      try {
        phase = "select-file";
        await page.locator("input[type=file]").setInputFiles({
          name: "synthetic.pdf",
          mimeType: "application/pdf",
          buffer: bytes,
        });
        phase = "click-upload";
        await page
          .getByRole("button", { name: "上传并读取", exact: true })
          .click();
        phase = "upload-result";
        const title = page.getByLabel("资料标题", { exact: true });
        const alert = page.getByRole("alert");
        await title.or(alert).first().waitFor();
        const details = JSON.stringify({
          ...progress(),
          alerts: await alert.allTextContents(),
        });
        assert.equal(await title.count(), 1, details);
        assert.equal(await title.isVisible(), true, details);
        assert.equal(await alert.count(), 0, details);
        phase = "verify-upload";
        const posted = requests.filter(
          (request) =>
            request.scenario === scenario && request.method === "POST",
        );
        assert.equal(posted.length, 1);
        assert.equal(posted[0].path, "/api/local/v2/intake/upload");
        const form = Object.fromEntries(posted[0].upload);
        assert.equal(form.filename, "synthetic.pdf");
        assert.equal(form.file.type, "application/pdf");
        assert.deepEqual(form.file.bytes, bytes);
        assert.deepEqual(
          Object.keys(form).filter((key) => key.startsWith("image")),
          Array.from({ length: images }, (_, i) => `image${i + 1}`),
        );
        let total = 0;
        for (let i = 1; i <= images; i++) {
          assert.equal(form[`image${i}`].type, "image/png");
          assert.deepEqual(
            form[`image${i}`].bytes.subarray(0, 8),
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
          );
          total += form[`image${i}`].bytes.length;
        }
        assert.ok(total <= 8 * 1024 * 1024);
        assert.equal(
          (await page.locator("body").textContent()).includes(
            "只提供了前 8 页截图供识别",
          ),
          images === 8,
        );
        phase = "verify-isolation";
        await assertPrivateStorage(page);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
      } finally {
        phase = "close-context";
        await context.close();
        phase = "complete";
      }
    },
  );
}
test(
  "lost scan-upload acknowledgment retries the identical original and ordered image group without encoding PNGs again",
  { timeout: 15000 },
  async () => {
    const scenario = "upload-scanned-lost";
    const { context, page, external, errors } = await open(scenario);
    const bytes = uploadPdf(9);
    try {
      await page.evaluate(() => {
        const encode = HTMLCanvasElement.prototype.toBlob;
        window.__pngEncodings = 0;
        HTMLCanvasElement.prototype.toBlob = function (...args) {
          window.__pngEncodings++;
          return encode.apply(this, args);
        };
      });
      await page.locator("input[type=file]").setInputFiles({
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: bytes,
      });
      await page
        .getByRole("button", { name: "上传并读取", exact: true })
        .click();
      await page.getByRole("alert").waitFor();
      const posted = () =>
        requests.filter((r) => r.scenario === scenario && r.method === "POST");
      assert.equal(posted().length, 1);
      assert.equal(await page.locator("input[type=file]").isDisabled(), true);
      assert.equal(
        await page.getByLabel("资料标题", { exact: true }).count(),
        0,
      );
      assert.equal(await page.evaluate(() => window.__pngEncodings), 8);
      await assertPrivateStorage(page);
      const retry = page.getByRole("button", {
        name: "重试同一次上传",
        exact: true,
      });
      assert.equal(await retry.isEnabled(), true);
      await retry.click();
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      const calls = posted();
      assert.equal(calls.length, 2);
      assert.ok(calls.every((r) => r.path === "/api/local/v2/intake/upload"));
      assert.deepEqual(calls[1].upload, calls[0].upload);
      const form = Object.fromEntries(calls[0].upload);
      assert.match(
        form.operationId,
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i,
      );
      assert.equal(form.contractVersion, VERSION);
      assert.equal(form.filename, "synthetic.pdf");
      assert.equal(form.file.type, "application/pdf");
      assert.deepEqual(form.file.bytes, bytes);
      assert.deepEqual(
        Object.keys(form).filter((key) => key.startsWith("image")),
        Array.from({ length: 8 }, (_, i) => `image${i + 1}`),
      );
      let total = 0;
      for (let i = 1; i <= 8; i++) {
        assert.equal(form[`image${i}`].type, "image/png");
        assert.deepEqual(
          form[`image${i}`].bytes.subarray(0, 8),
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        );
        total += form[`image${i}`].bytes.length;
      }
      assert.ok(total <= 8 * 1024 * 1024);
      assert.equal(await page.evaluate(() => window.__pngEncodings), 8);
      await assertPrivateStorage(page);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

test("an intake status revision cannot reset a pending course-creation operation", async () => {
  const { context, page, errors, external } = await open("course-pending");
  try {
    await page
      .getByLabel("课程名称", { exact: true })
      .fill("Pending Mathematics");
    const name = await page
      .getByLabel("课程名称", { exact: true })
      .elementHandle();
    await page.getByRole("button", { name: "创建课程", exact: true }).click();
    const retryCreate = page
      .getByRole("form", { name: "创建课程表单" })
      .getByRole("button", { name: "重试", exact: true });
    await retryCreate.waitFor();
    await page.evaluate(
      (courses) => window.__setCourses(courses),
      exactCourses,
    );
    await retryCreate.waitFor();
    const reread = page.waitForResponse((response) =>
      response.url().includes("/intake/status"),
    );
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .click();
    await reread;
    await retryCreate.waitFor();
    assert.equal(
      await name.evaluate(
        (element) =>
          element.isConnected && element.value === "Pending Mathematics",
      ),
      true,
    );
    await retryCreate.click();
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="课程"]')?.value ===
        "22222222-2222-4222-8222-222222222222",
    );
    const posts = requests.filter(
      (item) =>
        item.scenario === "course-pending" &&
        item.path === "/api/local/v2/courses",
    );
    assert.equal(posts.length, 2);
    assert.deepEqual(JSON.parse(posts[0].body), JSON.parse(posts[1].body));
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
});
test(
  "active scanned PDF is passively rendered without execution and uploads only the original and bounded ordered page images",
  { timeout: 15000 },
  async () => {
    const { context, page, external, errors } = await open("upload-unsafe");
    try {
      await page.evaluate(() => {
        window.__pdfExecuted = false;
      });
      await page.locator("input[type=file]").setInputFiles({
        name: "unsafe.pdf",
        mimeType: "application/pdf",
        buffer: uploadPdf(9, "", true),
      });
      await page
        .getByRole("button", { name: "上传并读取", exact: true })
        .click();
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      const uploads = requests.filter(
        (request) => request.scenario === "upload-unsafe",
      );
      assert.equal(uploads.length, 1);
      assert.equal(uploads[0].method, "POST");
      assert.equal(uploads[0].path, "/api/local/v2/intake/upload");
      const form = Object.fromEntries(uploads[0].upload);
      assert.deepEqual(form.file.bytes, uploadPdf(9, "", true));
      assert.deepEqual(
        Object.keys(form).filter((key) => key.startsWith("image")),
        Array.from({ length: 8 }, (_, index) => `image${index + 1}`),
      );
      for (let index = 1; index <= 8; index++) {
        assert.equal(form[`image${index}`].type, "image/png");
        assert.deepEqual(
          form[`image${index}`].bytes.subarray(0, 8),
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        );
      }
      assert.ok(
        Array.from(
          { length: 8 },
          (_, index) => form[`image${index + 1}`].bytes.length,
        ).reduce((total, size) => total + size, 0) <=
          8 * 1024 * 1024,
      );
      assert.equal(await page.evaluate(() => window.__pdfExecuted), false);
      await assertPrivateStorage(page);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

test(
  "restored draft edits and zero selected tasks save without retired contributor UI",
  { timeout: 15000 },
  async () => {
    const { context, page, external, errors } = await open("restore");
    try {
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      assert.equal(
        await page.getByLabel("资料标题", { exact: true }).inputValue(),
        "Synthetic restored title",
      );
      await page
        .getByLabel("资料标题", { exact: true })
        .fill("Edited browser title");
      await page.getByRole("checkbox", { name: "保存待办 1" }).uncheck();
      await page
        .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
        .click();
      await page.getByText("已确认保存到网站", { exact: true }).waitFor();
      const posted = requests.filter(
        (request) =>
          request.scenario === "restore" && request.method === "POST",
      );
      assert.equal(posted.length, 1);
      assert.equal(posted[0].path, "/api/local/v2/intake/confirm");
      assert.equal(posted[0].headers["x-workbench-csrf"], "synthetic-csrf");
      const body = JSON.parse(posted[0].body);
      assert.equal(body.classification.title, "Edited browser title");
      assert.deepEqual(body.tasks, []);
      assert.equal(body.intakeId, ID.intake);
      assert.equal(await page.locator(".intake-contributor").count(), 0);
      assert.equal(
        await page.getByText(contributorName, { exact: false }).count(),
        0,
      );
      assert.equal(await page.evaluate(() => window.__injected), undefined);
      assert.equal(await page.evaluate(() => window.__receipts.length), 1);
      const get = requests.find(
        (request) => request.scenario === "restore" && request.method === "GET",
      );
      assert.equal(get.query, "?intakeId=" + ID.intake);
      await assertPrivateStorage(page);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

test(
  "an invalid draft is rejected before its source or controls appear",
  { timeout: 15000 },
  async () => {
    const { context, page, external, errors } = await open("invalid");
    try {
      await page.getByRole("alert").waitFor();
      assert.ok(
        (await page.getByRole("alert").textContent()).includes(
          "INVALID_RESPONSE",
        ),
      );
      assert.equal(
        (await page.locator("body").textContent()).includes(invalidSecret),
        false,
      );
      assert.equal(await page.locator(".intake-draft").count(), 0);
      assert.equal(
        await page
          .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
          .count(),
        0,
      );
      assert.equal(
        requests.filter(
          (request) =>
            request.scenario === "invalid" && request.method === "POST",
        ).length,
        0,
      );
      await assertPrivateStorage(page);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

for (const scenario of ["preview", "legacy"]) {
  test(
    `${scenario} has no mutation controls or private intake network request`,
    { timeout: 15000 },
    async () => {
      const { context, page, external, errors } = await open(scenario);
      try {
        await page
          .getByText(
            "当前账号不能上传或确认新资料。请使用已获得上传权限的正式账号。",
            { exact: true },
          )
          .waitFor();
        assert.equal(
          await page
            .locator("input[type=file], .intake-actions, .intake-draft")
            .count(),
          0,
        );
        assert.equal(
          requests.filter((request) => request.scenario === scenario).length,
          0,
        );
        await assertPrivateStorage(page);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    },
  );
}

test(
  "a commit followed by 503 locks edits and retries the identical operation and body",
  { timeout: 15000 },
  async () => {
    const { context, page, external, errors } = await open("lost");
    try {
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      await page
        .getByLabel("资料标题", { exact: true })
        .fill("Lost response private edit");
      await page
        .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
        .click();
      await page.getByRole("alert").waitFor();
      assert.ok(
        (await page.getByRole("alert").textContent()).includes("UNAVAILABLE"),
      );
      assert.equal(await page.locator(".intake-success").count(), 0);
      assert.equal(
        await page.getByLabel("资料标题", { exact: true }).isDisabled(),
        true,
      );
      assert.equal(
        await page.getByRole("checkbox", { name: "保存待办 1" }).isDisabled(),
        true,
      );
      await page
        .getByRole("button", { name: "读取最新状态", exact: true })
        .click();
      await page.getByText("处理异常，结果待确认", { exact: true }).waitFor();
      await page
        .getByRole("button", { name: "确认上次保存结果", exact: true })
        .click();
      await page
        .getByText("资料已归档，当前为只读详情。", { exact: true })
        .waitFor();
      const posted = requests.filter(
        (request) => request.scenario === "lost" && request.method === "POST",
      );
      assert.equal(posted.length, 2);
      assert.equal(posted[0].body, posted[1].body);
      const body = JSON.parse(posted[0].body);
      assert.equal(body.classification.title, "Lost response private edit");
      assert.equal(body.expectedRevision, "intake-2");
      assert.match(
        body.operationId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      assert.equal(storedReceipts.has("lost:" + body.operationId), true);
      assert.equal(
        storedReceipts.get("lost:" + body.operationId).requestHash,
        await hashBody(body),
      );
      assert.equal(await page.evaluate(() => window.__receipts.length), 1);
      await assertPrivateStorage(page);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  },
);

test(
  "a new account confirms an AI course suggestion and saves its upload without an existing course",
  { timeout: 15000 },
  async () => {
    const { context, page, errors, external } = await open("new-course");
    try {
      await page
        .getByRole("heading", { name: "新建课程", exact: true })
        .waitFor();
      const save = page.getByRole("button", {
        name: "确认保存资料与所选待办",
        exact: true,
      });
      assert.equal(await save.isDisabled(), true);
      assert.equal(
        await page.getByLabel("课程名称", { exact: true }).inputValue(),
        "Suggested Mathematics",
      );
      await page.getByLabel("课程名称", { exact: true }).fill("My Mathematics");
      await page.getByLabel("课程代码（选填）", { exact: true }).fill("");
      await page.getByRole("button", { name: "创建课程", exact: true }).click();
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="课程"]')?.value ===
          "22222222-2222-4222-8222-222222222222",
      );
      assert.equal(await save.isEnabled(), true);
      await save.click();
      await page.waitForFunction(() => window.__receipts.length === 1);
      const created = requests.find(
        (r) =>
          r.scenario === "new-course" && r.path === "/api/local/v2/courses",
      );
      const confirmed = requests.find(
        (r) =>
          r.scenario === "new-course" &&
          r.path === "/api/local/v2/intake/confirm",
      );
      assert.equal(JSON.parse(created.body).name, "My Mathematics");
      assert.equal(
        JSON.parse(confirmed.body).classification.courseId,
        ID.course,
      );
      assert.equal(created.headers["x-workbench-csrf"], "synthetic-csrf");
      await assertPrivateStorage(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await context.close();
    }
  },
);

for (const scenario of [
  "poll-recovery",
  "poll-unknown",
  "poll-exhausted",
  "poll-unmount",
]) {
  test(`${scenario} reads status without repeating model work`, async () => {
    const { context, page, errors, external } = await open(scenario);
    try {
      await page.getByText("正在整理草稿", { exact: true }).waitFor();
      const read = async (delay) => {
        const response = page.waitForResponse(
          (item) =>
            item.request().method() === "GET" &&
            item.url().includes("/intake/status"),
        );
        await page.clock.runFor(delay);
        await response;
      };
      if (scenario === "poll-unmount") {
        await page.evaluate(() => window.__unmount());
      } else if (scenario === "poll-unknown") {
        await read(2000);
        await page.getByText("处理异常，结果待确认", { exact: true }).waitFor();
        assert.equal(
          await page
            .getByRole("button", {
              name: "确认保存资料与所选待办",
              exact: true,
            })
            .isDisabled(),
          true,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "尝试自动整理", exact: true })
            .isDisabled(),
          true,
        );
      } else {
        for (const delay of scenario === "poll-exhausted"
          ? [2000, 4000, 8000, 16000]
          : [2000])
          await read(delay);
        await page.getByRole("alert").waitFor();
        assert.match(
          await page.getByRole("alert").innerText(),
          /最后确认的状态/,
        );
        if (scenario === "poll-exhausted") {
          await page.clock.runFor(60000);
          assert.equal(pollReads.get(scenario), 5);
          await page
            .getByRole("button", { name: "读取最新状态", exact: true })
            .click();
        } else await read(4000);
        await page.getByLabel("资料标题", { exact: true }).waitFor();
        assert.equal(await page.getByRole("alert").count(), 0);
      }
      const reads = pollReads.get(scenario);
      await page.clock.runFor(60000);
      assert.equal(pollReads.get(scenario), reads);
      assert.equal(
        requests.filter(
          (item) => item.scenario === scenario && item.method !== "GET",
        ).length,
        0,
      );
      await assertPrivateStorage(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await context.close();
    }
  });
}

test("a new account selects a file then creates its course before starting recognition", async () => {
  const { context, page, errors, external } = await open("upload-new-course");
  try {
    const upload = page.getByRole("button", {
      name: "上传并读取",
      exact: true,
    });
    await page.locator("input[type=file]").setInputFiles({
      name: "course.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    assert.equal(await upload.isDisabled(), true);
    await page.getByLabel("课程名称", { exact: true }).fill("My first course");
    assert.equal(
      requests.filter((item) => item.scenario === "upload-new-course").length,
      0,
    );
    await page.getByRole("button", { name: "创建课程", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="课程"]').value ===
        "22222222-2222-4222-8222-222222222222",
    );
    const acknowledged = [
      { ...exactCourses[0], name: "Directory confirmed course" },
    ];
    await page.evaluate(
      (courses) => window.__setCourses(courses),
      acknowledged,
    );
    await page
      .getByRole("option", { name: /Directory confirmed course/ })
      .waitFor({ state: "attached" });
    await page.evaluate(() => window.__setCourses([]));
    await page
      .getByRole("option", { name: /Directory confirmed course/ })
      .waitFor({ state: "detached" });
    assert.equal(await upload.isDisabled(), true);
    assert.equal(
      requests.filter(
        (item) =>
          item.scenario === "upload-new-course" &&
          item.path.includes("/intake/"),
      ).length,
      0,
    );
    await page.evaluate(
      (courses) => window.__setCourses(courses),
      acknowledged,
    );
    assert.equal(await upload.isEnabled(), true);
    assert.equal(
      requests.filter(
        (item) =>
          item.scenario === "upload-new-course" &&
          item.path.includes("/intake/"),
      ).length,
      0,
    );
    await upload.click();
    await page.getByLabel("资料标题", { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel("课程", { exact: true }).inputValue(),
      ID.course,
    );
    assert.equal(
      requests.filter(
        (item) =>
          item.scenario === "upload-new-course" &&
          item.path.endsWith("/upload"),
      ).length,
      1,
    );
    await assertPrivateStorage(page);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
});

test("review shows negotiated failure and coverage without claiming complete recognition", async () => {
  for (const width of [375, 390, 1280]) {
    const { context, page, external, errors } = await open("facts-review");
    try {
      await page.setViewportSize({ width, height: 900 });
      await page
        .getByText(
          "提取的文字超过自动整理上限。请查看处理状态，或拆分文件后重新上传。",
          { exact: false },
        )
        .waitFor();
      await page
        .getByText(
          "只提供了前 8 页截图供识别；其余页面未提供截图，请在原件可用时查看。",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await page.getByText("只识别了前8页", { exact: false }).count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("button", { name: "确认归档", exact: true })
          .isDisabled(),
        true,
      );
      await page
        .getByLabel("资料标题", { exact: true })
        .fill("Synthetic saved source");
      assert.equal(
        await page
          .getByRole("button", { name: "确认归档", exact: true })
          .isEnabled(),
        true,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        ),
        false,
      );
      assert.ok(
        requests.some(
          (r) =>
            r.scenario === "facts-review" &&
            r.path.endsWith("/status") &&
            r.headers["x-workbench-queue-summary"] === "facts-v2",
        ),
      );
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      await page.screenshot({
        path: `/tmp/unnc-intake-facts-review-${width}.png`,
        fullPage: true,
      });
    } finally {
      await context.close();
    }
  }
});

test("failed intake recovery allows choosing an available replacement course", async () => {
  const { context, page, external, errors } = await open("facts-no-course");
  try {
    const course = page.getByLabel("课程", { exact: true });
    await course.waitFor();
    await course.selectOption(ID.firstContributor);
    await page
      .getByLabel("资料标题", { exact: true })
      .fill("Synthetic replacement source");
    const confirm = page.getByRole("button", { name: "确认归档", exact: true });
    await confirm.waitFor({ state: "visible" });
    assert.equal(await confirm.isEnabled(), true);
    await confirm.click();
    await page.waitForFunction(() => window.__receipts.length === 1);
    const post = requests.find(
      (r) => r.scenario === "facts-no-course" && r.path.endsWith("/confirm"),
    );
    assert.equal(
      JSON.parse(post.body).classification.courseId,
      ID.firstContributor,
    );
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("expired diagnostic never claims that the original can definitely be saved", async () => {
  const { context, page, external, errors } = await open("facts-expired");
  try {
    await page.getByText("会话已超时，请重新选择文件上传。", { exact: true }).waitFor();
    await page
      .getByLabel("资料标题", { exact: true })
      .fill("Synthetic expired source");
    assert.equal(
      await page
        .getByRole("button", { name: "确认归档", exact: true })
        .isDisabled(),
      true,
    );
    await page.getByText("会话已超时，请重新选择文件上传。", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByText("原件已保留，可填写分类后保存资料", { exact: false })
        .count(),
      0,
    );
    assert.equal(
      requests.filter(
        (r) => r.scenario === "facts-expired" && r.method === "POST",
      ).length,
      0,
    );
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("an expired status still permits recovery of the original pending confirmation", async () => {
  const { context, page, errors, external } = await open(
    "facts-pending-expired",
  );
  try {
    await page
      .getByLabel("资料标题", { exact: true })
      .fill("Synthetic pending recovery");
    await page
      .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
      .click();
    await page.getByRole("alert").waitFor();
    await page
      .getByRole("button", { name: "读取最新状态", exact: true })
      .click();
    const retry = page.getByRole("button", {
      name: "确认上次保存结果",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(await retry.isEnabled(), true);
    await retry.click();
    await page.waitForFunction(() => window.__receipts.length === 1);
    const posts = requests.filter(
      (r) =>
        r.scenario === "facts-pending-expired" && r.path.endsWith("/confirm"),
    );
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body, posts[1].body);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
});

test("first server-confirmed expiry rejects a new operation without trapping a fake pending save", async () => {
  const { context, page, errors, external } = await open("facts-just-expired");
  try {
    await page
      .getByLabel("资料标题", { exact: true })
      .fill("Synthetic newly expired source");
    await page
      .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
      .click();
    await page.getByRole("alert").filter({ hasText: "会话已超时" }).waitFor();
    await page.getByText("会话已超时，请重新选择文件上传。", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "确认上次保存结果", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      requests.filter(
        (r) =>
          r.scenario === "facts-just-expired" && r.path.endsWith("/confirm"),
      ).length,
      1,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
});

for (const scenario of ["facts-expired-draft", "facts-expired-draft-compact"])
  test(`${scenario} retains the recognized draft and explains disabled confirmation`, async () => {
    const { context, page, errors, external } = await open(scenario);
    try {
      await page.getByLabel("资料标题", { exact: true }).waitFor();
      await page
        .getByText("会话已超时，请重新选择文件上传。", { exact: true })
        .waitFor();
      const refresh = page.getByRole("button", {
        name: "读取最新状态",
        exact: true,
      });
      assert.equal(await refresh.isVisible(), true);
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/local/v2/intake/status") &&
            response.request().method() === "GET",
        ),
        refresh.click(),
      ]);
      const label = scenario.endsWith("compact")
        ? "确认归档"
        : "确认保存资料与所选待办";
      assert.equal(
        await page
          .getByRole("button", { name: label, exact: true })
          .isDisabled(),
        true,
      );
      assert.equal(
        await page
          .getByText("解析完成！请核对课件信息后保存入库。", { exact: false })
          .count(),
        0,
      );
      assert.equal(
        requests.filter((r) => r.scenario === scenario && r.method === "POST")
          .length,
        0,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await context.close();
    }
  });

test("expired failed work cannot start new processing, while unknown work stays unknown", async () => {
  for (const scenario of ["facts-failed-expired", "facts-unknown-expired"]) {
    const { context, page, errors, external } = await open(scenario);
    try {
      if (scenario === "facts-failed-expired") {
        await page
          .getByText("会话已超时，请重新选择文件上传。", { exact: true })
          .waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "重新验证并恢复", exact: true })
            .isDisabled(),
          true,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "交给云端继续处理", exact: true })
            .count(),
          0,
        );
      } else {
        await page
          .getByText("处理结果尚未确认。可以更新状态，或移除此条待处理记录。", {
            exact: true,
          })
          .waitFor();
        assert.equal(
          await page
            .getByText("会话已超时，请重新选择文件上传。", { exact: true })
            .count(),
          0,
        );
      }
      assert.equal(
        requests.filter((r) => r.scenario === scenario && r.method === "POST")
          .length,
        0,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await context.close();
    }
  }
});
