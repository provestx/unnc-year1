// Actual LearningCalendar, owner-bound synthetic HTTP only. No user/model writes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(root + "/package.json"),
  { build } = createRequire(req.resolve("wrangler/package.json"))("esbuild"),
  { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-sources-")),
  owner = randomUUID(),
  other = randomUUID(),
  m1 = randomUUID(),
  m2 = randomUUID(),
  removed = randomUUID(),
  s1 = randomUUID(),
  s2 = randomUUID(),
  archived = randomUUID(),
  deleted = randomUUID(),
  today = "2026-10-30";
const task = (id, title, reviewLink) => ({
  id,
  pageId: id,
  title,
  due: today,
  completed: false,
  archived: false,
  version: "v1",
  notion: "",
  ...(reviewLink ? { reviewLink } : {}),
});
const link = (materialVersionId, sessionId) => ({
  version: 1,
  materialVersionId,
  sessionId,
  setId: randomUUID(),
  setRevision: "v1",
  questionId: "Q1",
  answerId: randomUUID(),
});
const tasks = [
  task("manual", "MANUAL_TASK"),
  task("derived", "M1_TASK"),
  task("multi", "MULTI_TASK"),
  task("gone", "DELETED_SOURCE_TASK"),
  task("review", "ACTIVE_REVIEW_TASK", link(m1, s1)),
  task("archive", "ARCHIVED_REVIEW_TASK", link(m1, archived)),
  task("deleted", "DELETED_REVIEW_TASK", link(m1, deleted)),
];
const zero = {
  answered: 0,
  dontKnow: 0,
  pending: 0,
  guidedAnswered: 0,
  guidedPending: 0,
};
let mode = "live",
  held = false,
  release,
  arrive;
const calls = [],
  gates = [];
function projection() {
  return {
    ownerId: mode === "other" ? other : owner,
    materials:
      mode === "other"
        ? [{ materialVersionId: m2, title: "BOB_SOURCE", courseId: null }]
        : [
            { materialVersionId: m2, title: "SOURCE_TWO", courseId: null },
            ...(mode === "live"
              ? [{ materialVersionId: m1, title: "SOURCE_ONE", courseId: null }]
              : []),
          ],
    activeSessionIds: [s1, s2],
    taskSources: [
      { taskId: "derived", materialVersionIds: [m1] },
      { taskId: "multi", materialVersionIds: [m1, m2] },
      { taskId: "gone", materialVersionIds: [removed] },
    ],
  };
}
const reviews = [
  {
    id: "active",
    title: "ACTIVE_QUESTION",
    reason: "需要复习",
    date: today,
    originalDate: today,
    deferred: false,
    deferReason: null,
    materialVersionId: m1,
    sessionId: s1,
    answerId: randomUUID(),
  },
  {
    id: "archived",
    title: "ARCHIVED_QUESTION",
    reason: "需要复习",
    date: today,
    originalDate: today,
    deferred: false,
    deferReason: null,
    materialVersionId: m1,
    sessionId: archived,
    answerId: randomUUID(),
  },
  {
    id: "deleted",
    title: "DELETED_QUESTION",
    reason: "需要复习",
    date: today,
    originalDate: today,
    deferred: false,
    deferReason: null,
    materialVersionId: removed,
    sessionId: deleted,
    answerId: randomUUID(),
  },
];
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import{useState}from'react';import{createRoot}from'react-dom/client';import{LearningCalendar}from'./app/account/LearningCalendar';import{ViewReadCacheProvider}from'./hooks/use-retained-state';import './app/design-tokens.css';const tasks=${JSON.stringify(tasks)};function App(){const[visible,setVisible]=useState(true),[other,setOther]=useState(false);window.visible=setVisible;window.other=setOther;return <ViewReadCacheProvider scope={other?'bob':'alice'} accountId={other?'${other}':'${owner}'} sessionToken={other?'b':'a'}>{visible&&<LearningCalendar today='${today}' tasks={other?[{id:'bob',pageId:'bob',title:'BOB_TASK',due:'${today}',completed:false,archived:false,version:'v1'}]:tasks} accountId={other?'${other}':'${owner}'} csrfToken={other?'b':'a'} onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{}}/>}</ViewReadCacheProvider>};window.scopeEvents=0;addEventListener('workbench-private-read-mismatch',()=>window.scopeEvents++);const original=fetch;window.fetch=(input,init)=>original(input,{...init,signal:undefined});createRoot(document.querySelector('#root')).render(<App/>);`,
  },
  outfile: dir + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
});
const server = http.createServer(async (request, response) => {
  const u = new URL(request.url, "http://local");
  calls.push({ path: u.pathname, method: request.method });
  if (["/app.js", "/app.css"].includes(u.pathname)) {
    response.setHeader(
      "Content-Type",
      u.pathname.endsWith("js") ? "text/javascript" : "text/css",
    );
    return response.end(fs.readFileSync(dir + u.pathname));
  }
  if (u.pathname.startsWith("/api/")) {
    let body = {};
    if (u.pathname.endsWith("/calendar"))
      body = {
        calendar: {
          from: u.searchParams.get("from"),
          to: u.searchParams.get("to"),
          coverage: "partial",
          provenance: projection(),
          activity: {
            [today]: {
              ...zero,
              answered: 9,
              sources: [
                { ...zero, answered: 2, materialVersionId: m1, sessionId: s1 },
                { ...zero, answered: 3, materialVersionId: m2, sessionId: s2 },
                {
                  ...zero,
                  answered: 4,
                  materialVersionId: m1,
                  sessionId: archived,
                },
              ],
            },
          },
        },
      };
    else if (u.pathname.endsWith("/review-plan")) {
      body = {
        reviewPlan: {
          from: u.searchParams.get("from"),
          to: u.searchParams.get("to"),
          coverage: "complete",
          reviews: structuredClone(
            reviews.filter(
              (review) =>
                projection().activeSessionIds.includes(review.sessionId) &&
                projection().materials.some(
                  (material) =>
                    material.materialVersionId === review.materialVersionId,
                ),
            ),
          ),
        },
      };
      if (held) {
        held = false;
        arrive?.();
        await new Promise((r) => {
          release = r;
          gates.push(r);
        });
      }
    } else if (u.pathname.endsWith("/task-deadlines"))
      body = { taskDeadlines: { coverage: "complete", basis: {}, due: {} } };
    else if (u.pathname.endsWith("/review-preferences"))
      body = { preferences: { revision: null, maxItems: 10, maxMinutes: 25 } };
    response.setHeader("Content-Type", "application/json");
    return response.end(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", ...body }),
    );
  }
  response.setHeader("Content-Type", "text/html");
  response.end(
    '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>*{box-sizing:border-box}body{font:14px system-ui;margin:12px}</style><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
try {
  for (const width of [390, 1280]) {
    mode = "live";
    const context = await browser.newContext({
        viewport: { width, height: 900 },
      }),
      page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) => {
      assert.equal(new URL(route.request().url()).origin, origin);
      return route.continue();
    });
    await page.goto(origin);
    const calendar = page.getByRole("region", {
      name: "学习日历",
      exact: true,
    });
    await calendar.getByRole("button", { name: /MANUAL_TASK/ }).waitFor();
    const show = async (label) =>
      calendar
        .getByRole("group", { name: "日历模块", exact: true })
        .getByRole("button", { name: label, exact: true })
        .click();
    await show("复习");
    await calendar.getByRole("button", { name: /ACTIVE_QUESTION/ }).waitFor();
    await page.waitForTimeout(300);
    const beforeFocus = calls.filter((call) =>
      call.path.startsWith("/api/"),
    ).length;
    await page.evaluate(() => {
      window.originalCalendar = document.querySelector(
        '[aria-label="学习日历"]',
      );
      window.calendarMutations = [];
      window.visibilityChanges = [];
      document.addEventListener("visibilitychange", () =>
        window.visibilityChanges.push(document.visibilityState),
      );
      new MutationObserver(() => {
        if (!document.body.textContent.includes("ACTIVE_QUESTION"))
          window.calendarMutations.push("visible review disappeared");
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      window.dispatchEvent(new Event("focus"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const otherTab = await page.context().newPage();
    await otherTab.bringToFront();
    await page.bringToFront();
    await page.waitForTimeout(800);
    assert.equal(
      calls.filter((call) => call.path.startsWith("/api/")).length,
      beforeFocus,
    );
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelector('[aria-label="学习日历"]') ===
          window.originalCalendar,
      ),
      true,
    );
    assert.deepEqual(await page.evaluate(() => window.calendarMutations), []);
    assert.deepEqual(await page.evaluate(() => window.visibilityChanges), [
      "hidden",
      "visible",
    ]);
    await otherTab.close();
    const invalidateLearning = () =>
      page.evaluate(
        (accountId) =>
          window.dispatchEvent(
            new CustomEvent("workbench-private-write", {
              detail: { accountId, prefixes: ["learning:"] },
            }),
          ),
        owner,
      );
    // A different tab can archive or restore while an older read is in flight.
    held = true;
    const staleArrival = new Promise((r) => (arrive = r));
    await invalidateLearning();
    await staleArrival;
    const active = reviews.shift();
    await invalidateLearning();
    await page.waitForFunction(
      () => !document.body.textContent.includes("ACTIVE_QUESTION"),
    );
    release();
    await page.waitForTimeout(200);
    assert.equal(
      await calendar.getByRole("button", { name: /ACTIVE_QUESTION/ }).count(),
      0,
    );
    reviews.unshift(active);
    await invalidateLearning();
    await calendar.getByRole("button", { name: /ACTIVE_QUESTION/ }).waitFor();
    await show("任务");
    assert.match(await calendar.innerText(), /手动添加 · 无关联资料/);
    assert.match(await calendar.innerText(), /SOURCE_ONE/);
    assert.match(await calendar.innerText(), /SOURCE_TWO/);
    assert.equal(
      await calendar
        .getByRole("button", {
          name: /ARCHIVED_QUESTION|DELETED_QUESTION|ARCHIVED_REVIEW_TASK|DELETED_REVIEW_TASK|DELETED_SOURCE_TASK/,
          includeHidden: true,
        })
        .count(),
      0,
    );
    await show("练习记录");
    assert.match(
      await calendar.locator(".calendar-activity-main").innerText(),
      /5/,
    );
    await show("任务");
    held = true;
    const arrival = new Promise((r) => (arrive = r));
    await page.evaluate(
      (accountId) =>
        window.dispatchEvent(
          new CustomEvent("workbench-private-write", {
            detail: { accountId, prefixes: ["learning:"] },
          }),
        ),
      owner,
    );
    await arrival;
    mode = "deleted";
    await page.evaluate(
      ({ owner, m1 }) => {
        window.reentries = [];
        new MutationObserver(() => {
          if (
            document
              .querySelector(".calendar-summary")
              ?.textContent?.includes("SOURCE_ONE")
          )
            window.reentries.push("old source rendered");
        }).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        window.dispatchEvent(
          new CustomEvent("workbench-result-removed", {
            detail: { accountId: owner, resourceId: m1 },
          }),
        );
      },
      { owner, m1 },
    );
    await calendar.getByRole("button", { name: /MULTI_TASK/ }).waitFor();
    assert.equal(
      await calendar
        .getByRole("button", {
          name: /M1_TASK|ACTIVE_REVIEW_TASK|ACTIVE_QUESTION/,
          includeHidden: true,
        })
        .count(),
      0,
    );
    await show("练习记录");
    assert.match(
      await calendar.locator(".calendar-activity-main").innerText(),
      /3/,
    );
    await show("任务");
    assert.doesNotMatch(await calendar.innerText(), /SOURCE_ONE/);
    release();
    await page.waitForFunction(
      () =>
        !document
          .querySelector(".calendar-summary")
          ?.textContent?.includes("SOURCE_ONE"),
    );
    assert.deepEqual(await page.evaluate(() => window.reentries), []);
    await page.evaluate(() => window.visible(false));
    await calendar.waitFor({ state: "detached" });
    await page.evaluate(() => window.visible(true));
    await calendar.getByRole("button", { name: /MULTI_TASK/ }).waitFor();
    assert.doesNotMatch(
      await calendar.innerText(),
      /SOURCE_ONE|ARCHIVED_QUESTION/,
    );
    await page.reload();
    await calendar.getByRole("button", { name: /MULTI_TASK/ }).waitFor();
    assert.doesNotMatch(
      await calendar.innerText(),
      /SOURCE_ONE|ARCHIVED_QUESTION/,
    );
    mode = "other";
    await page.evaluate(() => window.other(true));
    await calendar.getByRole("button", { name: /BOB_TASK/ }).waitFor();
    assert.doesNotMatch(
      await calendar.innerText(),
      /MANUAL_TASK|MULTI_TASK|SOURCE_ONE|SOURCE_TWO/,
    );
    assert.equal(await page.evaluate(() => window.scopeEvents), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
  assert.equal(
    calls.some((c) => c.method === "POST"),
    false,
  );
  console.log(
    "PASS archived/deleted calendar actions excluded; source labels/manual/multi-source preserved; source deletion removes tasks/reviews/footprints, late reply/unmount/reload cannot revive; account switch isolated at 390/1280; no POST.",
  );
} finally {
  gates.forEach((r) => r());
  await browser.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
