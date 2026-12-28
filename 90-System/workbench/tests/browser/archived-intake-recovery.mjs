// Real React/Chromium against synthetic loopback data; no account or model writes.
// ARCHIVED_INTAKE_BASELINE=1 runs these same assertions against 2d7344f components.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "archived-intake-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const ids = {
  account: "11111111-1111-4111-8111-111111111111",
  intake: "55555555-5555-4555-8555-555555555555",
  course: "22222222-2222-4222-8222-222222222222",
  finalCourse: "33333333-3333-4333-8333-333333333333",
  material: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  other: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  original: "88888888-8888-4888-8888-888888888888",
  receipt: "77777777-7777-4777-8777-777777777777",
  otherOriginal: "99999999-9999-4999-8999-999999999999",
};
const committed = {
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
  retentionUntil: "2099-10-28T00:00:00Z",
};
const queuedArchive = {
  intakeId: ids.intake,
  filename: "Synthetic archived.pdf",
  courseId: ids.course,
  courseName: "Synthetic selected course",
  uploadedAt: "2026-10-28T00:00:00Z",
  updatedAt: "2026-10-28T00:01:00Z",
  generateExercises: false,
  state: "archived",
  stage: null,
  errorCode: null,
  materialVersionId: ids.material,
  reviewRequired: false,
};
const courseRows = [
  {
    courseId: ids.course,
    name: "Synthetic upload course A",
    code: "SYN-A",
    academicYear: "2026-2027",
    term: "semester_1",
    aliases: [],
  },
  {
    courseId: ids.finalCourse,
    name: "Synthetic archived course B",
    code: "SYN-B",
    academicYear: "2026-2027",
    term: "semester_1",
    aliases: [],
  },
];
let browser, server, origin;
const scenarios = new Map();
before(async () => {
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {ArchivedIntakeDetails} from './app/intake/ArchivedIntakeDetails';
import {ProcessingQueue} from './app/intake/ProcessingQueue';
import {Stage2Workspace} from './app/stage2-workspace';
const principal={kind:'account',accountId:'${ids.account}',dataOwner:'${ids.account}',username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};
const courses=${JSON.stringify(courseRows)};
const queueMode=new URLSearchParams(location.search).has('queue');
const navigateDirectory=new URLSearchParams(location.search).has('directory');
const queueProps={principal,courses,csrfToken:'synthetic',targetIntakeId:new URLSearchParams(location.search).has('inspect')?'${ids.intake}':undefined,onCourses:(...args)=>{window.navigation.push(args);if(navigateDirectory)window.render({directory:true,target:args[1],course:args[0]});},onPractice:(id)=>window.practiceNavigation.push(id),onArchived:()=>{},onProtectionChange:()=>{},onBeforeWithdraw:async()=>true,onMaterialChange:()=>{}};
const root=createRoot(document.getElementById('root'));
window.navigation=[];window.practiceNavigation=[];
window.render=(patch={})=>{window.props={...window.props,...patch};flushSync(()=>root.render(window.props.open===false?null:window.props.directory?<Stage2Workspace principal={principal} csrfToken="synthetic" mode="disabled" learningEnabled={false} materialLifecycleEnabled={false} presentation="courses" currentCourseId={window.props.course} practiceMaterialVersionId={window.props.target} onChanged={()=>{}} onProtectionChange={()=>{}}/>:queueMode?<ProcessingQueue {...queueProps}/>:<ArchivedIntakeDetails {...window.props} onMaterial={(...args)=>window.navigation.push(args)}/>))};
window.render({status:{state:'committed',receipt:{materialVersionId:'${ids.material}',committedAt:'2026-10-28T00:00:00Z'},draft:null},accountId:'${ids.account}',courseId:'${ids.course}',courses:[],csrfToken:'synthetic'});`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins:
      process.env.ARCHIVED_INTAKE_BASELINE === "1"
        ? [
            {
              name: "baseline-components",
              setup(builder) {
                builder.onLoad(
                  {
                    filter:
                      /\/(ArchivedIntakeDetails|IntakePanel|ProcessingQueue|material-preview)\.tsx$/,
                  },
                  ({ path: filename }) => ({
                    contents: execFileSync(
                      "git",
                      [
                        "show",
                        "2d7344f:90-System/workbench/" +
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
    if (url.pathname === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end(fs.readFileSync(path.join(temp, "harness.js")));
    }
    if (url.pathname === "/harness.css") {
      res.writeHead(200, { "Content-Type": "text/css" });
      return res.end(fs.readFileSync(path.join(temp, "harness.css")));
    }
    if (url.pathname === "/global.css") {
      res.writeHead(200, { "Content-Type": "text/css" });
      return res.end(fs.readFileSync(path.join(app, "app/globals.css")));
    }
    if (!url.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(
        '<link rel="stylesheet" href="/global.css"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
      );
    }
    const scenario = scenarios.get(
      req.headers.cookie?.match(/scenario=([^;]+)/)?.[1],
    );
    assert.ok(scenario);
    scenario.requests.push({ method: req.method, path: url.pathname });
    const json = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/local/v2/materials/initial-questions")
      return json(null);
    if (url.pathname === "/api/local/v2/courses") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "X-Workbench-Read-Owner": ids.account,
        "X-Workbench-Read-Grant": encodeURIComponent("one"),
      });
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          courses: courseRows,
        }),
      );
    }
    if (url.pathname === "/api/local/v2/materials/mine")
      return json({
        contractVersion: "unnc-stage2-v1",
        materials: [
          {
            materialVersionId: ids.material,
            filename: "Synthetic archived.pdf",
            courseId: ids.finalCourse,
            committedAt: "2026-10-28T00:01:00Z",
          },
        ],
      });
    if (url.pathname === "/api/local/v2/intake/queue")
      return json({
        contractVersion: "unnc-stage2-v1",
        items: [
          {
            ...queuedArchive,
            state: scenario.queueState ?? queuedArchive.state,
            materialVersionId:
              !scenario.queueState || scenario.queueState === "archived"
                ? ids.material
                : null,
          },
        ],
        nextCursor: null,
      });
    if (url.pathname === "/api/local/v2/intake/status") return json(committed);
    if (url.pathname === "/api/local/v2/intake/pending")
      return json({
        contractVersion: "unnc-stage2-v1",
        items: [],
        nextCursor: null,
      });
    if (url.pathname !== "/api/local/v2/materials/preview") {
      res.writeHead(404);
      return res.end("{}");
    }
    const index = ++scenario.reads;
    const id = url.searchParams.get("materialVersionId");
    if (scenario.hold)
      await new Promise((resolve) => scenario.releases.push(resolve));
    if (res.destroyed) return;
    res.writeHead(scenario.fail && index === 1 ? 503 : 200, {
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: id,
        personalOriginal: scenario.empty
          ? null
          : {
              materialVersionId: id,
              receiptId: ids.receipt,
              originalId: id === ids.other ? ids.otherOriginal : ids.original,
            },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    args: ["--no-sandbox"],
    headless: true,
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function fixture(options = {}) {
  const name = String(scenarios.size);
  const state = { reads: 0, requests: [], releases: [], ...options };
  scenarios.set(name, state);
  const context = await browser.newContext();
  await context.addCookies([{ name: "scenario", value: name, url: origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(
    origin +
      (options.queue
        ? "/?queue=1" +
          (options.directory ? "&directory=1" : "") +
          (options.inspect ? "&inspect=1" : "")
        : "/"),
  );
  return { page, state, errors, context };
}
async function until(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(predicate());
}
test("archived original has one read owner, one retry, and no contradictory alerts", async () => {
  const { page, state, errors, context } = await fixture({ fail: true });
  try {
    await page.getByRole("alert").first().waitFor();
    await page.waitForTimeout(100);
    assert.equal(
      state.reads,
      1,
      "opening archived details must issue one descriptor GET",
    );
    assert.equal(
      await page.getByRole("link", { name: "我的私人原件" }).count(),
      0,
    );
    state.hold = true;
    await page
      .getByRole("button", { name: "重新读取本人资料状态" })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await until(() => state.reads === 2);
    assert.equal(
      await page.getByRole("button", { name: "重新读取本人资料状态" }).count(),
      0,
    );
    const spinner = page
      .getByRole("status")
      .filter({ hasText: "正在读取本人资料状态" })
      .locator("svg");
    assert.equal(
      await spinner.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "spin",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await spinner.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "none",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "我的私人原件" })
        .getAttribute("aria-busy"),
      "true",
    );
    assert.equal(
      await page.getByRole("button", { name: "查看这份课程资料" }).isEnabled(),
      true,
    );
    state.hold = false;
    state.releases.splice(0).forEach((release) => release());
    await page.getByRole("link", { name: "我的私人原件" }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(state.reads, 2);
    assert.equal(await page.locator(".material-preview .spin").count(), 0);
    assert.ok(state.requests.every((request) => request.method === "GET"));
    assert.deepEqual(errors, []);
  } finally {
    state.releases.splice(0).forEach((release) => release());
    await context.close();
  }
});
test("archive navigation uses the exact version without guessing from upload intent or draft", async () => {
  const { page, context } = await fixture();
  try {
    await page.getByRole("button", { name: "查看这份课程资料" }).click();
    assert.deepEqual(await page.evaluate(() => window.navigation), [
      [ids.material, undefined],
    ]);
    await page.evaluate(() =>
      window.render({
        courseId: undefined,
        status: {
          state: "committed",
          receipt: {
            materialVersionId: window.props.status.receipt.materialVersionId,
          },
          draft: {
            value: {
              classification: {
                courseId: "33333333-3333-4333-8333-333333333333",
              },
              warnings: [],
            },
          },
        },
      }),
    );
    await page.getByRole("button", { name: "查看这份课程资料" }).click();
    assert.deepEqual((await page.evaluate(() => window.navigation))[1], [
      ids.material,
      undefined,
    ]);
  } finally {
    await context.close();
  }
});
test("missing original settles loading; leaving and returning can recover", async () => {
  const { page, state, context } = await fixture({ empty: true });
  try {
    await page
      .getByText("此记录未返回可用的私人原件引用。", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "我的私人原件" })
        .getAttribute("aria-busy"),
      "false",
    );
    state.empty = false;
    await page.evaluate(() => window.render({ open: false }));
    await page.evaluate(() => window.render({ open: true }));
    await page.getByRole("link", { name: "我的私人原件" }).waitFor();
    assert.equal(state.reads, 2);
    assert.equal(
      await page
        .getByText("此记录未返回可用的私人原件引用。", { exact: true })
        .count(),
      0,
    );
  } finally {
    await context.close();
  }
});
test("late original read cannot populate a different archived version", async () => {
  const { page, state, context } = await fixture({ hold: true });
  try {
    await until(() => state.reads > 0);
    await page.evaluate(
      (materialVersionId) =>
        window.render({
          status: { state: "committed", receipt: { materialVersionId } },
        }),
      ids.other,
    );
    await until(() => state.reads >= 2);
    state.hold = false;
    state.releases.splice(0).forEach((release) => release());
    await page.getByRole("link", { name: "我的私人原件" }).waitFor();
    assert.equal(state.reads, 2);
    assert.ok(
      (
        await page
          .getByRole("link", { name: "我的私人原件" })
          .getAttribute("href")
      ).includes(ids.otherOriginal),
    );
    assert.equal(
      await page.getByRole("status").filter({ hasText: "正在读取" }).count(),
      0,
    );
  } finally {
    state.releases.splice(0).forEach((release) => release());
    await context.close();
  }
});

test("queue to archived details to directory preserves the version without forcing upload course", async () => {
  const { page, state, errors, context } = await fixture({ queue: true });
  try {
    await page.getByText("保存详情与管理", { exact: true }).click();
    await page
      .getByRole("button", { name: "查看保存到课程", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "已保存的资料",
      exact: true,
    });
    await dialog
      .getByRole("link", { name: "我的私人原件", exact: true })
      .waitFor();
    await dialog.getByRole("button", { name: "关闭核对", exact: true }).click();
    await page
      .getByRole("button", { name: "查看保存到课程", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "查看这份课程资料", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.navigation), [
      [ids.course, ids.material],
    ]);
    assert.equal(await dialog.count(), 0);
    assert.equal(
      state.reads,
      1,
      "closing and reopening retains the verified mounted preview",
    );
    assert.ok(state.requests.every((request) => request.method === "GET"));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("queue waiting animation stops on failure and honors reduced motion", async () => {
  const { page, state, context } = await fixture({
    queue: true,
    queueState: "queued",
  });
  try {
    const row = page.locator('[data-guide-intake="' + ids.intake + '"]');
    const spinner = row.locator(".processing-state .spin");
    await spinner.waitFor();
    assert.equal(
      await spinner.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "spin",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await spinner.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "none",
    );
    state.queueState = "failed";
    await page.getByRole("button", { name: "刷新进度", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-guide-intake]")?.dataset.state ===
        "failed",
    );
    assert.equal(await spinner.count(), 0);
    assert.equal(
      await row
        .getByRole("button", { name: "查看处理状态", exact: true })
        .isEnabled(),
      true,
    );
    assert.ok(state.requests.every((request) => request.method === "GET"));
  } finally {
    await context.close();
  }
});

test("archived queue entry does not force the old upload course after review", async () => {
  const { page, context } = await fixture({ queue: true });
  try {
    await page
      .getByRole("button", { name: "查看这份课程资料", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.navigation), [
      [ids.course, ids.material],
    ]);
  } finally {
    await context.close();
  }
});

for (const entry of ["queue", "details"])
  test(`reviewed A-to-B archive opens actual course B from ${entry}`, async () => {
    const { page, state, context } = await fixture({
      queue: true,
      directory: true,
    });
    try {
      if (entry === "details") {
        await page.getByText("保存详情与管理", { exact: true }).click();
        await page
          .getByRole("button", { name: "查看保存到课程", exact: true })
          .click();
        await page
          .getByRole("dialog", { name: "已保存的资料", exact: true })
          .getByRole("button", { name: "查看这份课程资料", exact: true })
          .click();
      } else
        await page
          .getByRole("button", { name: "查看这份课程资料", exact: true })
          .click();
      const material = page.getByRole("dialog", {
        name: "Synthetic archived.pdf",
        exact: true,
      });
      await material
        .getByText("Synthetic archived course B", { exact: true })
        .waitFor();
      assert.deepEqual(await page.evaluate(() => window.navigation), [
        [ids.course, ids.material],
      ]);
      assert.equal(
        await material
          .getByText("Synthetic upload course A", { exact: true })
          .count(),
        0,
      );
      assert.ok(state.requests.every((request) => request.method === "GET"));
    } finally {
      await context.close();
    }
  });

test("an archive without generated questions keeps its version across queue, detail and practice entry without generating anything", async () => {
  const { page, state, errors, context } = await fixture({
    queue: true,
    inspect: true,
  });
  try {
    const row = page.locator('[data-guide-intake="' + ids.intake + '"]');
    await row
      .getByRole("button", { name: "去补题或补识别", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.practiceNavigation), [
      ids.material,
    ]);
    await row.getByText("保存详情与管理", { exact: true }).click();
    await row
      .getByRole("button", { name: "查看保存到课程", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "已保存的资料",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "查看这份资料的练习准备", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.practiceNavigation), [
      ids.material,
      ids.material,
    ]);
    assert.equal(await dialog.count(), 0);
    await row
      .getByRole("button", { name: "查看这份课程资料", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.navigation), [
      [ids.course, ids.material],
    ]);
    assert.ok(
      state.requests.some((request) =>
        request.path.endsWith("/initial-questions"),
      ),
    );
    assert.ok(state.requests.every((request) => request.method === "GET"));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
