// Configured local Worker only; ordinary synthetic accounts, no model calls.
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root =
    process.env.PERFORMANCE_ROOT || path.resolve(import.meta.dirname, "../.."),
  variant = process.env.PERFORMANCE_VARIANT || "candidate",
  req = createRequire(root + "/package.json"),
  { chromium } = req("playwright"),
  { startNativeFixture } = await import(
    pathToFileURL(root + "/tests/browser/native-fixture.mjs")
  );
const f = await startNativeFixture({
    usernames: ["provest", "perf_bob"],
    ownerUsername: "provest",
  }),
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox"],
  }),
  context = await browser.newContext(),
  page = await context.newPage();
let releaseData = () => {};
let failed = true;
try {
  const me = await f.login(page, "provest");
  for (let i = 0; i < 24; i++) {
    const r = await f.api(context, "/api/local/v2/courses", {
      operationId: randomUUID(),
      name: "PERF synthetic course " + i + " " + "x".repeat(80),
      code: "PERF" + i,
      academicYear: "2026-2027",
      term: "semester_1",
    });
    assert.equal(r.status(), 200);
  }
  const task = await f.api(context, "/api/local/v2/tasks/save", {
    opId: randomUUID(),
    kind: "create",
    patch: { title: "PERF_TASK", due: null },
  });
  assert.equal(task.status(), 200);
  const fullResponse = await context.request.get(f.url + "/api/local/data"),
    fullText = await fullResponse.text(),
    full = JSON.parse(fullText);
  assert.equal(full.account.id, me.account.id);
  const taskResponse = await context.request.get(
      f.url + "/api/local/tasks/data",
    ),
    taskText = await taskResponse.text(),
    taskData = JSON.parse(taskText);
  assert.equal(taskData.tasks.length, 1);
  assert.equal(taskData.account.id, me.account.id);
  if (variant === "candidate") {
    assert.equal(taskData.courses, undefined);
    assert.equal(taskData.questions, undefined);
    assert.ok(Buffer.byteLength(taskText) < Buffer.byteLength(fullText));
  }
  const principal = await (await f.api(context, "/api/local/v2/me")).json();
  await page.evaluate(
    ({ full, principal }) => {
      const {
        questions,
        sessions,
        feedback,
        recordings,
        cloudSync,
        ...snapshot
      } = full;
      void questions;
      void sessions;
      void feedback;
      void recordings;
      void cloudSync;
      localStorage.setItem(
        "unnc:device-result:v2:" + full.account.id + ":tasks:workspace",
        JSON.stringify({
          accountId: full.account.id,
          key: "tasks:workspace",
          savedAt: Date.now(),
          scope: principal.grantRevision,
          value: { week: "未登记", project: "我的课程空间", ...snapshot },
        }),
      );
    },
    { full, principal },
  );
  const starts = {},
    ends = {};
  let dataReleased = false;
  const dataGate = new Promise(
    (resolve) =>
      (releaseData = () => {
        dataReleased = true;
        resolve();
      }),
  );
  await page.route("**/api/local/data", async (route) => {
    await dataGate;
    await route.continue();
  });
  for (const endpoint of ["/auth/me", "/api/local/v2/me"])
    await page.route("**" + endpoint, async (route) => {
      starts[endpoint] = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 180));
      const r = await route.fetch();
      ends[endpoint] = performance.now();
      await route.fulfill({ response: r });
    });
  const start = performance.now();
  await page.reload({ waitUntil: "commit" });
  await page.getByRole("region", { name: "学习日历", exact: true }).waitFor();
  const visible = performance.now() - start;
  assert.equal(
    dataReleased,
    false,
    "cached shell must appear before the held full-data response",
  );
  assert.equal(
    await page.evaluate(() =>
      document.documentElement.hasAttribute("data-workbench-session-hidden"),
    ),
    false,
  );
  const auth = {
    accessStartedBeforeAuthFinished:
      starts["/api/local/v2/me"] < ends["/auth/me"],
    cacheVisibleMs: visible,
    verifiedNetworkSpanMs:
      Math.max(...Object.values(ends)) - Math.min(...Object.values(starts)),
    authToAccessStartMs: starts["/api/local/v2/me"] - starts["/auth/me"],
  };
  if (variant === "candidate")
    assert.equal(auth.accessStartedBeforeAuthFinished, true);
  const dataDone = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/local/data",
  );
  releaseData();
  await dataDone;
  await page.unroute("**/api/local/data");
  for (const endpoint of ["/auth/me", "/api/local/v2/me"])
    await page.unroute("**" + endpoint);
  const pdf = f.files.find((file) => file.path.endsWith(".pdf"));
  assert.ok(pdf);
  const url = f.url + "/api/local/file?path=" + encodeURIComponent(pdf.path);
  const first = await context.request.get(url),
    firstBytes = (await first.body()).length,
    etag = first.headers().etag;
  const second = await context.request.get(url, {
      headers: { "If-None-Match": etag ?? '"baseline-no-validator"' },
    }),
    secondBytes = (await second.body()).length;
  if (variant === "candidate") {
    assert.equal(second.status(), 304);
    assert.equal(secondBytes, 0);
    assert.equal(
      first.headers()["cache-control"],
      "private, no-cache, must-revalidate",
    );
  }
  await f.login(page, "perf_bob");
  const foreign = await context.request.get(url, {
    headers: { "If-None-Match": etag ?? '"baseline"' },
  });
  assert.ok([403, 404].includes(foreign.status()));
  assert.notEqual(foreign.status(), 304);
  console.log(
    "WORKER_REFRESH_PERFORMANCE",
    JSON.stringify({
      variant,
      courses: 24,
      fullBytes: Buffer.byteLength(fullText),
      tasksBytes: Buffer.byteLength(taskText),
      auth,
      pdf: {
        firstBytes,
        secondStatus: second.status(),
        secondBytes,
        foreignStatus: foreign.status(),
      },
    }),
  );
  failed = false;
} finally {
  releaseData();
  await browser.close();
  await f.close({ failed });
}
