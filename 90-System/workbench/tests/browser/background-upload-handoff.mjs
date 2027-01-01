import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Synthetic stored metadata and real React owner/list; no HTTP upload or model work.
// BASELINE=1 reproduces handoff cards returning after server pagination/reload.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "upload-handoff-")),
  require = createRequire(app + "/package.json"),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const ids = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  intake: "33333333-3333-4333-8333-333333333333",
  other: "44444444-4444-4444-8444-444444444444",
  local: "local:55555555-5555-4555-8555-555555555555",
  operation: "66666666-6666-4666-8666-666666666666",
  material: "77777777-7777-4777-8777-777777777777",
  receipt: "88888888-8888-4888-8888-888888888888",
  original: "99999999-9999-4999-8999-999999999999",
};
const entry = {
  localId: ids.local,
  operationId: ids.operation,
  filename: "Synthetic handled.docx",
  size: 32,
  lastModified: 7,
  courseId: ids.course,
  generateExercises: false,
  phase: "accepted",
  intakeId: ids.intake,
  hasFile: false,
};
let browser, server, origin;
before(async () => {
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{useState}from'react';import{BackgroundIntakeUploadProvider,useBackgroundIntakeUploads}from'./hooks/use-background-intake-uploads';import{BackgroundUploadList}from'./app/intake/BackgroundUploadList';import{ProcessingQueue}from'./app/intake/ProcessingQueue';const ids=${JSON.stringify(ids)},key='background-intake:'+ids.account;window.storageWrites=0;const originalSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key)window.storageWrites++;return originalSet.call(this,k,v)};if(!sessionStorage.getItem(key))sessionStorage.setItem(key,JSON.stringify({trackedLocalId:ids.local,entries:[${JSON.stringify(entry)}],confirmations:[]}));function Probe(){const b=useBackgroundIntakeUploads();window.background=b;const[serverIds,setServerIds]=useState(location.search.includes('other')?[ids.other]:[ids.intake]);window.setServerIds=(next)=>{history.replaceState(null,'',next.includes(ids.intake)?'/':'/?other=1');setServerIds(next)};return location.search.includes('queue')?<ProcessingQueue principal={{kind:'account',accountId:ids.account,dataOwner:ids.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'}} csrfToken='synthetic' courses={[{courseId:ids.course,academicYear:'2026-2027',term:'semester_1',name:'Synthetic course',code:'SYN',aliases:[]}]} targetIntakeId={ids.local} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} onProtectionChange={()=>{}}/>:<BackgroundUploadList serverIntakeIds={serverIds} onOpen={()=>{}}/>}
import {ViewReadCacheProvider} from './hooks/use-retained-state';
createRoot(document.getElementById('root')).render(
  <ViewReadCacheProvider scope={ids.account} accountId={ids.account}>
    <BackgroundIntakeUploadProvider accountId={ids.account} csrfToken='synthetic'>
      <Probe/>
    </BackgroundIntakeUploadProvider>
  </ViewReadCacheProvider>,
);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: temp + "/harness.js",
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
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

      ...(process.env.BASELINE === "1"
        ? [
            {
              name: "baseline-handoff",
              setup(b) {
                b.onLoad(
                  {
                    filter:
                      /\/(use-background-intake-uploads|BackgroundUploadList|ProcessingQueue)\.tsx$/,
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
        : []),
    ],
  });
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://fixture");
    assert.equal(
      req.method,
      "GET",
      "handoff and target recovery never dispatch writes",
    );
    const json = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (
      url.pathname === "/api/local/v2/intake/queue" ||
      url.pathname === "/api/local/v2/intake/pending"
    )
      return json({
        contractVersion: "unnc-stage2-v1",
        items: [],
        nextCursor: null,
      });
    if (url.pathname === "/api/local/v2/intake/status")
      return json({
        contractVersion: "unnc-stage2-v1",
        intakeId: ids.intake,
        revision: "committed-1",
        state: "committed",
        attempt: 1,
        receipt: {
          receiptId: ids.receipt,
          intakeId: ids.intake,
          accountId: ids.account,
          serverSha256: "d".repeat(64),
          byteLength: 32,
          originalId: ids.original,
          verifiedAt: "2026-10-28T00:00:00Z",
          materialVersionId: ids.material,
          committedAt: "2026-10-28T00:01:00Z",
        },
        draft: null,
        failure: null,
        retentionUntil: "2099-01-01T00:00:00Z",
      });
    if (url.pathname === "/api/local/v2/materials/preview")
      return json({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: ids.material,
        personalOriginal: null,
      });
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(404);
      return res.end("{}");
    }
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(fs.readFileSync(temp + url.pathname));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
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
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(temp, { recursive: true, force: true });
});
test("original-only PDF warning remains visible after reload while handoff is unobserved", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.addInitScript(
    ({ ids, entry }) => {
      const key = "background-intake:" + ids.account;
      if (!sessionStorage.getItem(key))
        sessionStorage.setItem(
          key,
          JSON.stringify({
            trackedLocalId: ids.local,
            entries: [{ ...entry, filename: "source.pdf", originalOnly: true }],
            confirmations: [],
          }),
        );
    },
    { ids, entry },
  );
  try {
    await page.goto(origin + "/?other=1");
    await page.getByText(/扫描页可能无法识别/).waitFor();
    await page.reload();
    await page.getByText(/扫描页可能无法识别/).waitFor();
    await page.goto(origin + "/?queue=1");
    await page
      .locator("[data-group=current]")
      .getByText(/扫描页可能无法识别/)
      .waitFor();
  } finally {
    await context.close();
  }
});
test("a handoff already observed in server queue stays hidden after pagination and refresh without losing local target", async () => {
  const context = await browser.newContext(),
    page = await context.newPage();
  try {
    await page.goto(origin);
    await page.waitForFunction(
      (id) => Boolean(window.background?.get(id)),
      ids.local,
    );
    assert.equal(await page.locator("[data-background-upload]").count(), 0);
    await page.waitForTimeout(50);
    await page.evaluate((id) => window.setServerIds([id]), ids.other);
    await page.waitForTimeout(50);
    assert.equal(
      await page.locator("[data-background-upload]").count(),
      0,
      "completed server handoff must not return as waiting card",
    );
    assert.equal(
      await page.evaluate(
        (id) => window.background.get(id).intakeId,
        ids.local,
      ),
      ids.intake,
    );
    await page.reload();
    await page.waitForFunction(
      (id) => Boolean(window.background?.get(id)),
      ids.local,
    );
    assert.equal(await page.locator("[data-background-upload]").count(), 0);
    const stored = await page.evaluate(
      (account) =>
        JSON.parse(sessionStorage.getItem("background-intake:" + account)),
      ids.account,
    );
    assert.equal(stored.trackedLocalId, ids.local);
    assert.equal(stored.entries[0].intakeId, ids.intake);
    const writes = await page.evaluate(() => window.storageWrites);
    await page.evaluate((id) => {
      window.background.acknowledge([id]);
      window.background.acknowledge([id]);
    }, ids.intake);
    assert.equal(
      await page.evaluate(() => window.storageWrites),
      writes,
      "repeated acknowledgment must not persist or rerender unchanged state",
    );
  } finally {
    await context.close();
  }
});
test("unobserved accepted upload remains reachable until its first server queue appearance", async () => {
  const context = await browser.newContext(),
    page = await context.newPage();
  try {
    await page.goto(origin + "/?other=1");
    await page
      .getByRole("button", { name: "查看处理进度", exact: true })
      .waitFor();
    await page.evaluate((id) => window.setServerIds([id]), ids.intake);
    await page.waitForFunction(
      () => !document.querySelector("[data-background-upload]"),
    );
    await page.waitForTimeout(50);
    await page.evaluate((id) => window.setServerIds([id]), ids.other);
    await page.waitForTimeout(50);
    assert.equal(await page.locator("[data-background-upload]").count(), 0);
    assert.equal(
      await page.evaluate(
        (id) => window.background.get(id).intakeId,
        ids.local,
      ),
      ids.intake,
    );
  } finally {
    await context.close();
  }
});

test("only a validated queue GET can recover a lost upload receipt, never a retained row", async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const cachedKey = "unnc:device-result:v2:" + ids.account + ":queue:page";
  const server = {
    contractVersion: "unnc-stage2-v1",
    items: [
      {
        intakeId: ids.intake,
        filename: entry.filename,
        courseId: ids.course,
        courseName: "Synthetic course",
        generateExercises: false,
        uploadedAt: "2026-10-28T00:00:00Z",
        updatedAt: "2026-10-28T00:00:01Z",
        state: "archived",
        stage: null,
        errorCode: null,
        materialVersionId: ids.material,
        reviewRequired: false,
        uploadReceipt: { accountId: ids.account, operationId: ids.operation },
      },
    ],
    nextCursor: null,
  };
  await page.addInitScript(
    ({ ids, entry, server, cachedKey }) => {
      const pending = { ...entry, phase: "unknown", outcomeUnconfirmed: true };
      delete pending.intakeId;
      sessionStorage.setItem(
        "background-intake:" + ids.account,
        JSON.stringify({
          trackedLocalId: ids.local,
          entries: [pending],
          confirmations: [],
        }),
      );
      localStorage.setItem(
        cachedKey,
        JSON.stringify({
          accountId: ids.account,
          key: "queue:page",
          savedAt: Date.now(),
          value: server,
        }),
      );
    },
    { ids, entry, server, cachedKey },
  );
  let offline = true;
  const writes = [];
  page.on("request", (request) => {
    if (request.method() === "POST") writes.push(request.url());
  });
  await page.route("**/intake/queue?*", async (route) => {
    assert.equal(route.request().headers()["x-workbench-queue-receipts"], "1");
    return offline
      ? route.fulfill({ status: 503, body: "unavailable" })
      : route.fulfill({ json: server });
  });
  await page.goto(origin + "/?queue=1");
  await page
    .getByText(/暂时无法更新进度，列表仍显示上次的结果/)
    .first()
    .waitFor();
  await page.locator("[data-guide-intake]").waitFor();
  const local = page.locator("[data-background-upload]");
  assert.equal(await local.count(), 1);
  assert.equal(
    await page.evaluate((id) => window.background.get(id).intakeId, ids.local),
    undefined,
  );
  offline = false;
  await page.getByRole("button", { name: "刷新进度", exact: true }).click();
  await local.waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-guide-intake]").count(), 1);
  assert.equal(
    await page.evaluate((id) => window.background.get(id).intakeId, ids.local),
    ids.intake,
  );
  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)),
    cachedKey,
  );
  assert.equal(stored.value.items[0].uploadReceipt, undefined);
  assert.deepEqual(writes, []);
});

test("out-of-window local target remains reachable after server detail acknowledgment and reload", async () => {
  const context = await browser.newContext(),
    page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(origin + "/?queue=1&other=1");
    const target = page.getByRole("button", {
      name: "查看处理进度",
      exact: true,
    });
    await target.click();
    await page
      .getByRole("region", { name: "已保存的资料详情", exact: true })
      .waitFor();
    await page.waitForFunction(
      (id) => window.background.get(id).acknowledged === true,
      ids.local,
    );
    assert.equal(await page.locator("[data-background-upload]").count(), 0);
    await page.getByRole("button", { name: "关闭核对", exact: true }).click();
    await page.reload();
    await page.waitForFunction(
      (id) => Boolean(window.background?.get(id)),
      ids.local,
    );
    assert.equal(await page.locator("[data-background-upload]").count(), 0);
    assert.equal(
      await page.evaluate(
        (id) => window.background.get(id).intakeId,
        ids.local,
      ),
      ids.intake,
    );
    await page
      .getByRole("button", { name: "查看本次上传", exact: true })
      .click();
    await page
      .getByRole("region", { name: "已保存的资料详情", exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a validated queue receipt arriving before POST replaces only the matching transfer", async (t) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const release = Promise.withResolvers();
  t.after(async () => {
    release.resolve();
    await context.close();
  });
  let operationId;
  await page.route("**/intake/upload", async (route) => {
    await release.promise;
    await route.abort();
  });
  await page.route("**/intake/queue?*", (route) =>
    route.fulfill({
      json: {
        contractVersion: "unnc-stage2-v1",
        nextCursor: null,
        items: operationId
          ? [
              {
                intakeId: ids.other,
                filename: "Same.docx",
                courseId: ids.course,
                courseName: "Synthetic course",
                generateExercises: false,
                uploadedAt: "2026-10-28T00:00:00Z",
                updatedAt: "2026-10-28T00:00:01Z",
                state: "queued",
                stage: null,
                errorCode: null,
                materialVersionId: null,
                reviewRequired: false,
                uploadReceipt: { accountId: ids.account, operationId },
              },
            ]
          : [],
      },
    }),
  );
  await page.goto(origin + "/?queue=1");
  const refresh = page.getByRole("button", { name: "刷新进度", exact: true });
  await refresh.waitFor();
  const started = page.waitForRequest("**/intake/upload");
  const local = await page.evaluate(
    (courseId) =>
      window.background.start({
        courseId,
        generateExercises: false,
        file: new File(["fixture"], "Same.docx", {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
      }),
    ids.course,
  );
  await started;
  const name = page.getByText("Same.docx", { exact: true });
  operationId = ids.original;
  await refresh.click();
  await page.locator("[data-guide-intake]").waitFor();
  assert.equal(
    await name.count(),
    2,
    "different operations with identical names remain distinct",
  );
  operationId = await page.evaluate(
    (id) => window.background.get(id).operationId,
    local,
  );
  await refresh.click();
  await page
    .locator('[data-background-upload="' + local + '"]')
    .waitFor({ state: "detached" });
  assert.equal(await name.count(), 1);
  assert.equal(
    await page.evaluate((id) => window.background.get(id).phase, local),
    "uploading",
    "visual handoff does not settle the pending POST",
  );
});
