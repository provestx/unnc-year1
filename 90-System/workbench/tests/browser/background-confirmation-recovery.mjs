// Synthetic loopback service with real React, IntakeSession and background owner.
// BASELINE=1 loads the d17f6ef owner/panel to reproduce the missing recovery exit.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "confirmation-recovery-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const ids = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  intake: "33333333-3333-4333-8333-333333333333",
  material: "44444444-4444-4444-8444-444444444444",
  receipt: "55555555-5555-4555-8555-555555555555",
  original: "66666666-6666-4666-8666-666666666666",
};
const stamp = "2026-10-28T00:00:00Z";
const status = (committed = false) => ({
  contractVersion: "unnc-stage2-v1",
  intakeId: ids.intake,
  revision: committed ? "committed-2" : "awaiting-1",
  state: committed ? "committed" : "awaiting_confirmation",
  attempt: 1,
  receipt: {
    receiptId: ids.receipt,
    intakeId: ids.intake,
    accountId: ids.account,
    serverSha256: "d".repeat(64),
    byteLength: 32,
    originalId: ids.original,
    verifiedAt: stamp,
    materialVersionId: committed ? ids.material : null,
    committedAt: committed ? stamp : null,
  },
  draft: {
    revision: "draft-1",
    value: {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: ids.course,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: 1,
        materialType: "lecture",
        title: "Synthetic archive",
        confidence: "high",
        evidence: [{ page: 1, excerpt: "SYNTHETIC SOURCE" }],
      },
      tasks: [],
      warnings: [],
    },
  },
  failure: null,
  retentionUntil: "2099-01-01T00:00:00Z",
});
const canonical = (value) =>
  value && typeof value === "object"
    ? Array.isArray(value)
      ? value.map(canonical)
      : Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
    : value;
const scenarios = new Map();
let server, browser, origin;
before(async () => {
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';
import {useBackgroundIntakeUploads,BackgroundIntakeUploadProvider} from './hooks/use-background-intake-uploads';
import {IntakePanel} from './app/intake/IntakePanel';
const id=${JSON.stringify(ids)};
const principal={kind:'account',accountId:id.account,dataOwner:id.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};
const courses=[{courseId:id.course,academicYear:'2026-2027',term:'semester_1',name:'Synthetic course',code:'SYN',aliases:[]}];
window.receipts=[];
window.editorVisible=true;
window.toggleEditor=(visible)=>{window.editorVisible=visible;render()};
function Probe(){const background=useBackgroundIntakeUploads();window.background=background;return window.editorVisible?<IntakePanel compactReview principal={principal} csrfToken='synthetic' exactCourses={courses} intakeId={id.intake} reviewCourseId={id.course} retainedSession={background.getConfirmation(id.intake)?.session?{accountId:id.account,value:background.getConfirmation(id.intake).session}:undefined} onCommitted={receipt=>window.receipts.push(receipt)} onProtectionChange={()=>{}} onMaterial={(...args)=>window.materialNavigation=args}/>:null}
const root=createRoot(document.getElementById('root'));function render(){root.render(<BackgroundIntakeUploadProvider accountId={id.account} csrfToken='synthetic'><Probe/></BackgroundIntakeUploadProvider>)}render();`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins:
      process.env.BASELINE === "1"
        ? [
            {
              name: "baseline",
              setup(b) {
                b.onLoad(
                  {
                    filter:
                      /\/(IntakePanel|use-background-intake-uploads)\.tsx$/,
                  },
                  ({ path: filename }) => ({
                    contents: execFileSync(
                      "git",
                      [
                        "show",
                        "d17f6ef:90-System/workbench/" +
                          path.relative(app, filename),
                      ],
                      { cwd: app, encoding: "utf8" },
                    ),
                    loader: "tsx",
                    resolveDir: path.dirname(filename),
                  }),
                );
              },
            },
          ]
        : [],
  });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(
        fs.readFileSync(path.join(temp, path.basename(url.pathname))),
      );
    }
    if (!url.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(
        '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
      );
    }
    const s = scenarios.get(req.headers.cookie?.match(/scenario=([^;]+)/)?.[1]);
    assert.ok(s);
    s.requests.push({ method: req.method, path: url.pathname });
    const json = (value, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/local/v2/intake/status") {
      if (s.statusFailure) return json({}, 503);
      const snapshot = status(s.committed);
      if (typeof s.explicitExpired === "boolean")
        snapshot.retentionExpired = s.explicitExpired;
      if (s.holdStatus)
        await new Promise((resolve) => s.statusReleases.push(resolve));
      if (!res.destroyed) return json(snapshot);
      return;
    }
    if (url.pathname === "/api/local/v2/intake/confirm") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      s.posts.push(input);
      if (s.mode === "expired")
        return json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "RECLAIMED",
              retryable: false,
              requestId: "synthetic-expired",
            },
          },
          409,
        );
      if (s.posts.length === 1 && s.mode === "conflict")
        return json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "synthetic-conflict",
            },
          },
          409,
        );
      if (s.posts.length === 1 && s.mode === "not-received") {
        return json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-lost-receipt",
            },
          },
          503,
        );
      }
      if (!s.committed) {
        s.committed = true;
        s.commits++;
        s.receipt = {
          contractVersion: "unnc-stage2-v1",
          saved: true,
          operationId: input.operationId,
          requestHash: createHash("sha256")
            .update(JSON.stringify(canonical(input)))
            .digest("hex"),
          intakeId: ids.intake,
          intakeRevision: "committed-2",
          materialVersionId: ids.material,
          uploadReceiptId: ids.receipt,
          taskIds: [],
          savedAt: stamp,
        };
      }
      if (s.posts.length === 1) {
        return json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-lost-receipt",
            },
          },
          503,
        );
      }
      if (s.hold) await new Promise((resolve) => s.releases.push(resolve));
      return json(s.receipt);
    }
    if (url.pathname === "/api/local/v2/materials/preview")
      return json({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: ids.material,
        personalOriginal: null,
      });
    return json({}, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function fixture(mode) {
  const key = String(scenarios.size);
  const s = {
    mode,
    requests: [],
    posts: [],
    commits: 0,
    committed: false,
    hold: false,
    releases: [],
    statusReleases: [],
  };
  scenarios.set(key, s);
  const context = await browser.newContext();
  await context.addCookies([{ name: "scenario", value: key, url: origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin);
  return { page, s, context, errors };
}
async function unknown(page) {
  await page.waitForFunction(
    (id) => window.background?.getConfirmation(id)?.phase === "unknown",
    ids.intake,
  );
}
for (const mode of ["committed", "not-received"])
  test(`explicit recovery reuses original confirmation after ${mode} response loss`, async () => {
    const { page, s, context, errors } = await fixture(mode);
    try {
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await unknown(page);
      assert.equal(s.posts.length, 1);
      assert.equal(await page.evaluate(() => window.receipts.length), 0);
      await page
        .getByRole("button", { name: "更新保存状态", exact: true })
        .click();
      await page.waitForTimeout(100);
      assert.equal(s.posts.length, 1, "read refresh must stay GET-only");
      s.hold = true;
      const recover = page.getByRole("button", {
        name: "核对并重试原保存",
        exact: true,
      });
      await recover.evaluate((button) => {
        button.click();
        button.click();
      });
      await page.waitForFunction(
        (id) => window.background.getConfirmation(id).phase === "saving",
        ids.intake,
      );
      for (let n = 0; s.posts.length < 2 && n < 100; n++)
        await page.waitForTimeout(10);
      assert.equal(s.posts.length, 2, "double click must admit one retry");
      assert.deepEqual(
        s.posts[1],
        s.posts[0],
        "operation ID, revision and entire body must match",
      );
      s.hold = false;
      s.releases.splice(0).forEach((release) => release());
      await page.waitForFunction(() => window.receipts.length === 1);
      assert.equal(s.commits, 1);
      assert.equal(s.posts.length, 2);
      assert.ok(
        s.requests.every(
          (request) =>
            request.method === "GET" ||
            request.path === "/api/local/v2/intake/confirm",
        ),
        "recovery never dispatches upload, parse, draft or AI work",
      );
      assert.equal(
        await page.evaluate(
          (id) => window.background.getConfirmation(id).phase,
          ids.intake,
        ),
        "confirmed",
      );
      assert.deepEqual(errors, []);
    } finally {
      s.releases.splice(0).forEach((release) => release());
      await context.close();
    }
  });
test("refresh without original session shows committed details without inventing a matching receipt", async () => {
  const { page, s, context, errors } = await fixture("committed");
  try {
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await unknown(page);
    await page.reload();
    await page
      .getByRole("region", { name: "已归档资料详情", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "核对并重试原保存", exact: true })
        .count(),
      0,
    );
    assert.equal(await page.evaluate(() => window.receipts.length), 0);
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).phase,
        ids.intake,
      ),
      "unknown",
    );
    assert.equal(s.posts.length, 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("returning to the editor retains the original pending save and its recovery action", async () => {
  const { page, s, context } = await fixture("not-received");
  try {
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await unknown(page);
    const pending = await page.evaluate(
      (id) => window.background.getConfirmation(id).session.pendingConfirmation,
      ids.intake,
    );
    await page.evaluate(() => window.toggleEditor(false));
    await page.evaluate(() => window.toggleEditor(true));
    await page
      .getByRole("button", { name: "核对并重试原保存", exact: true })
      .click();
    await page.waitForFunction(() => window.receipts.length === 1);
    assert.deepEqual(s.posts[1], pending);
    assert.equal(s.commits, 1);
  } finally {
    await context.close();
  }
});
test("a stale read cannot replace a recovered receipt and read failures have feedback", async () => {
  const { page, s, context } = await fixture("not-received");
  try {
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await unknown(page);
    await page.waitForTimeout(100);
    s.statusFailure = true;
    await page
      .getByRole("button", { name: "更新保存状态", exact: true })
      .click();
    await page
      .getByText("保存状态读取失败，请重试读取；原保存结果仍未确认。", {
        exact: true,
      })
      .waitFor();
    s.statusFailure = false;
    s.holdStatus = true;
    await page
      .getByRole("button", { name: "更新保存状态", exact: true })
      .click();
    await page
      .getByRole("button", { name: "正在读取保存状态…", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "核对并重试原保存", exact: true })
      .click();
    await page.waitForFunction(() => window.receipts.length === 1);
    s.holdStatus = false;
    s.statusReleases.splice(0).forEach((release) => release());
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).phase,
        ids.intake,
      ),
      "confirmed",
    );
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).message,
        ids.intake,
      ),
      "资料已归档。",
    );
    assert.equal(s.posts.length, 2);
    assert.equal(s.commits, 1);
  } finally {
    s.statusReleases.splice(0).forEach((release) => release());
    await context.close();
  }
});
test("a known revision conflict retains its edit path and cannot replay as transport recovery", async () => {
  const { page, s, context } = await fixture("conflict");
  try {
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await unknown(page);
    assert.equal(
      await page
        .getByRole("button", { name: "核对并重试原保存", exact: true })
        .count(),
      0,
    );
    await page
      .getByRole("button", { name: "保留修改，继续编辑", exact: true })
      .click();
    await page.getByRole("button", { name: "确认归档", exact: true }).waitFor();
    assert.equal(s.posts.length, 1);
    assert.equal(s.commits, 0);
  } finally {
    await context.close();
  }
});

test("definite expiry survives old-format background status without another save", async () => {
  const { page, s, context, errors } = await fixture("expired");
  try {
    await page.getByLabel("资料标题", { exact: true }).waitFor();
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await page.waitForFunction(
      (id) =>
        window.background.getConfirmation(id)?.phase === "failed" &&
        window.background.getConfirmation(id)?.status,
      ids.intake,
    );
    await page.getByText("文件已过保留期，请重新选择文件上传。", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "确认归档", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).canRetry,
        ids.intake,
      ),
      false,
    );
    assert.equal(
      await page.evaluate(
        (id) =>
          window.background.getConfirmation(id).session.current
            .retentionExpired,
        ids.intake,
      ),
      true,
    );
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).message,
        ids.intake,
      ),
      "暂存已结束，无法保存；原件可能已回收。",
    );
    assert.equal(s.posts.length, 1);
    assert.equal(s.commits, 0);
    await page.reload();
    await page.getByText("文件已过保留期，请重新选择文件上传。", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "确认归档", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate(
        (id) => window.background.getConfirmation(id).canRetry,
        ids.intake,
      ),
      false,
    );
    assert.equal(s.posts.length, 1, "reload must not dispatch a save");
    s.explicitExpired = false;
    s.mode = "committed";
    await page.evaluate(
      (id) => window.background.checkConfirmation(id),
      ids.intake,
    );
    await page.waitForFunction(
      (id) =>
        window.background.getConfirmation(id)?.status?.retentionExpired ===
        false,
      ids.intake,
    );
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await page.waitForFunction(() => window.receipts.length === 1);
    assert.equal(
      s.posts.length,
      2,
      "new saving requires a deliberate click after fresh server status",
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
