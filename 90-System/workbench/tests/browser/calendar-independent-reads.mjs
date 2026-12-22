// Actual component, synthetic owner-scoped responses and delayed calendar.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
test("fresh review plan displays while calendar activity is delayed", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-independent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const owner = "11111111-1111-4111-8111-111111111111",
    material = "22222222-2222-4222-8222-222222222222",
    session = "33333333-3333-4333-8333-333333333333",
    answer = "44444444-4444-4444-8444-444444444444",
    today = "2026-11-03";
  await build({
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `import React from 'react';import{createRoot}from'react-dom/client';import{LearningCalendar}from'./app/account/LearningCalendar';import{ViewReadCacheProvider}from'./hooks/use-retained-state';createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='s' accountId='${owner}' sessionToken='s'><LearningCalendar today='${today}' tasks={[{id:'task-1',pageId:'task-1',title:'Independent synthetic task',due:'${today}',completed:false,archived:false}]} accountId='${owner}' csrfToken='s' initialView={{selected:'${today}',module:'review'}} onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{}}/></ViewReadCacheProvider>);`,
    },
    outfile: path.join(dir, "app.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: { "@": root },
  });
  let releaseCalendar;
  let failSource = false,
    failCalendar = false,
    denyCalendar = false,
    fastWithProvenance = false,
    sourceRequests = 0,
    calendarRequests = 0,
    notModified = 0,
    title = "Source",
    wrongOwner = false,
    race = null;
  const provenance = () => ({
    ownerId: wrongOwner ? "55555555-5555-4555-8555-555555555555" : owner,
    materials: [{ materialVersionId: material, title, courseId: null }],
    activeSessionIds: [session],
    taskSources: [{ taskId: "task-1", materialVersionIds: [material] }],
  });
  const gate = new Promise((resolve) => {
    releaseCalendar = resolve;
  });
  const server = http.createServer(async (request, response) => {
    const u = new URL(request.url, "http://localhost");
    if (u.pathname === "/app.js" || u.pathname === "/app.css") {
      response.setHeader(
        "Content-Type",
        u.pathname.endsWith(".js") ? "text/javascript" : "text/css",
      );
      return response.end(fs.readFileSync(path.join(dir, u.pathname)));
    }
    response.setHeader("Content-Type", "application/json");
    if (u.pathname.endsWith("/calendar-provenance")) {
      sourceRequests++;
      if (race) {
        const initial = ++race.sourceCount === 1;
        const snapshot = {
          ...provenance(),
          materials: [
            {
              materialVersionId: material,
              title: initial ? "Old" : "Newest",
              courseId: null,
            },
          ],
        };
        await (initial ? race.source.promise : race.recheck.promise);
        return response.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            provenance: snapshot,
          }),
        );
      }
      if (failSource) {
        response.statusCode = 503;
        return response.end("{}");
      }
      return response.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          provenance: provenance(),
        }),
      );
    }
    if (u.pathname.endsWith("/calendar")) {
      calendarRequests++;
      if (race) {
        const snapshot = {
          ...provenance(),
          materials: [
            { materialVersionId: material, title: "New", courseId: null },
          ],
        };
        await race.calendar.promise;
        return response.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            calendar: {
              from: u.searchParams.get("from"),
              to: u.searchParams.get("to"),
              coverage: "complete",
              activity: {},
              provenance: snapshot,
            },
          }),
        );
      }
      if (denyCalendar || failCalendar) {
        response.statusCode = denyCalendar ? 401 : 503;
        return response.end("{}");
      }
      await gate;
      if (fastWithProvenance) {
        const tag = `"synthetic-${title}"`;
        response.setHeader("ETag", tag);
        if (request.headers["if-none-match"] === tag) {
          notModified++;
          response.statusCode = 304;
          return response.end();
        }
      }
      return response.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          calendar: {
            from: u.searchParams.get("from"),
            to: u.searchParams.get("to"),
            coverage: "complete",
            activity: {},
            ...(fastWithProvenance ? { provenance: provenance() } : {}),
          },
        }),
      );
    }
    if (u.pathname.endsWith("/review-plan"))
      return response.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          reviewPlan: {
            from: u.searchParams.get("from"),
            to: u.searchParams.get("to"),
            coverage: "complete",
            reviews: [
              {
                id: "review-1",
                title: "Independent synthetic review",
                reason: "需要复习",
                date: today,
                originalDate: today,
                deferred: false,
                deferReason: null,
                materialVersionId: material,
                sessionId: session,
                answerId: answer,
              },
            ],
          },
        }),
      );
    if (u.pathname.endsWith("/task-deadlines"))
      return response.end(
        JSON.stringify({
          taskDeadlines: { coverage: "complete", basis: {}, due: {} },
        }),
      );
    if (u.pathname.endsWith("/review-preferences"))
      return response.end(
        JSON.stringify({
          preferences: { revision: null, maxItems: 10, maxMinutes: 25 },
        }),
      );
    response.setHeader("Content-Type", "text/html");
    return response.end(
      '<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    releaseCalendar();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page
    .getByText("Independent synthetic review", { exact: true })
    .waitFor({ timeout: 10000 });
  assert.equal(
    await page.getByRole("button", { name: "开始复习" }).isDisabled(),
    false,
  );
  await page
    .getByRole("group", { name: "日历模块" })
    .getByRole("button", { name: "任务", exact: true })
    .click();
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .waitFor({ timeout: 10000 });
  releaseCalendar();
  failSource = true;
  await page.reload();
  await page
    .getByRole("group", { name: "日历模块" })
    .getByRole("button", { name: "任务", exact: true })
    .click();
  await page
    .getByText("任务来源暂时无法核对，请稍后重试。", { exact: true })
    .waitFor({ timeout: 10000 });

  // A fast, authorized calendar already contains the source projection: no
  // second request is needed, and a write forces a fresh projection.
  failSource = false;
  fastWithProvenance = true;
  sourceRequests = 0;
  calendarRequests = 0;
  await page.reload();
  await page
    .getByRole("group", { name: "日历模块" })
    .getByRole("button", { name: "任务", exact: true })
    .click();
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .getByText("来源：Source", { exact: true })
    .waitFor();
  await page.waitForTimeout(400);
  assert.equal(calendarRequests, 1);
  assert.equal(sourceRequests, 0);
  title = "Source v2";
  await page.evaluate((accountId) => {
    window.dispatchEvent(
      new CustomEvent("workbench-private-write", {
        detail: { accountId, prefixes: ["materials:"] },
      }),
    );
  }, owner);
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .getByText("来源：Source v2", { exact: true })
    .waitFor();
  assert.equal(calendarRequests, 2);
  assert.equal(sourceRequests, 0);

  // A change from another tab has no local write event. Returning to the
  // retained month must revalidate its ETag instead of trusting a 15s value.
  const calendarResponse = () =>
    page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/learning/calendar"),
    );
  await page.getByRole("button", { name: "显示整月" }).click();
  let response = calendarResponse();
  await page.getByRole("button", { name: "上个月", exact: true }).click();
  await response;
  title = "Source v3";
  response = calendarResponse();
  await page.getByRole("button", { name: "下个月", exact: true }).click();
  await response;
  await page.getByRole("button", { name: "回到今天", exact: true }).click();
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .getByText("来源：Source v3", { exact: true })
    .waitFor();
  assert.equal(calendarRequests, 4);
  assert.equal(sourceRequests, 0);
  response = calendarResponse();
  await page.getByRole("button", { name: "上个月", exact: true }).click();
  await response;
  response = calendarResponse();
  await page.getByRole("button", { name: "下个月", exact: true }).click();
  await response;
  await page.getByRole("button", { name: "回到今天", exact: true }).click();
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .getByText("来源：Source v3", { exact: true })
    .waitFor();
  assert.equal(notModified, 1);
  assert.equal(sourceRequests, 0);

  // Both endpoints can take snapshots in either order and return in the
  // opposite order. Conflicting snapshots must be re-read after both finish.
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  for (const first of ["calendar", "source"]) {
    race = {
      calendar: deferred(),
      source: deferred(),
      recheck: deferred(),
      sourceCount: 0,
    };
    const initialSource = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith("/calendar-provenance"),
    );
    await page.reload();
    await initialSource;
    await page
      .getByRole("group", { name: "日历模块" })
      .getByRole("button", { name: "任务", exact: true })
      .click();
    race[first].resolve();
    await page
      .getByRole("button", { name: /Independent synthetic task/ })
      .getByText(first === "calendar" ? "来源：New" : "来源：Old", {
        exact: true,
      })
      .waitFor();
    const recheck = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith("/calendar-provenance"),
    );
    race[first === "calendar" ? "source" : "calendar"].resolve();
    await recheck;
    assert.equal(await page.getByText("来源：Old", { exact: true }).count(), 0);
    assert.equal(await page.getByText("来源：New", { exact: true }).count(), 0);
    race.recheck.resolve();
    await page
      .getByRole("button", { name: /Independent synthetic task/ })
      .getByText("来源：Newest", { exact: true })
      .waitFor();
    assert.equal(race.sourceCount, 2);
  }
  race = null;

  // A failed activity endpoint still starts the separately authorized source
  // endpoint, so tasks can be shown without inventing activity coverage.
  failCalendar = true;
  sourceRequests = 0;
  await page.reload();
  await page
    .getByRole("group", { name: "日历模块" })
    .getByRole("button", { name: "任务", exact: true })
    .click();
  await page
    .getByRole("button", { name: /Independent synthetic task/ })
    .getByText("来源：Source v3", { exact: true })
    .waitFor();
  assert.equal(sourceRequests, 1);

  // Denied or mismatched owner responses never fall through to cached data.
  await page.addInitScript(() => {
    window.privateReadEvents = 0;
    for (const event of [
      "workbench-auth-expired",
      "workbench-private-read-mismatch",
    ])
      window.addEventListener(event, () => window.privateReadEvents++);
  });
  failCalendar = false;
  denyCalendar = true;
  sourceRequests = 0;
  await page.reload();
  await page.waitForFunction(() => window.privateReadEvents > 0);
  assert.equal(sourceRequests, 0);
  assert.equal(
    await page.getByText("来源：Source v3", { exact: true }).count(),
    0,
  );
  denyCalendar = false;
  wrongOwner = true;
  await page.reload();
  await page.waitForFunction(() => window.privateReadEvents > 0);
  assert.equal(
    await page.getByText("来源：Source v3", { exact: true }).count(),
    0,
  );
});
