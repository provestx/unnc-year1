// Isolated component regressions. Transport/cache adapters use synthetic data;
// these checks do not exercise Worker authorization, storage or a real model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  session: "22222222-2222-4222-8222-222222222222",
  material: "33333333-3333-4333-8333-333333333333",
  answer: "44444444-4444-4444-8444-444444444444",
  revision: "55555555-5555-4555-8555-555555555555",
  operation: "66666666-6666-4666-8666-666666666666",
};
const session = {
  ownerId: ids.owner,
  sessionId: ids.session,
  revision: ids.revision,
  updatedAt: "2026-10-26T01:00:00Z",
  state: "active",
  readOnly: false,
  mode: "recall",
  source: {
    selection: { materialVersionId: ids.material },
    questions: [{ questionId: "q1", prompt: "请解释这个关系。" }],
  },
  answers: [
    {
      answerId: ids.answer,
      questionId: "q1",
      text: "这是合成作答。",
      savedAt: "2026-10-26T00:59:00Z",
      grade: {
        answerId: ids.answer,
        questionId: "q1",
        verdict: "partial",
        errorKind: "minor",
        feedback: "合成反馈。",
        nextPrompt: "这个关系的前提是什么？",
        sources: [{ page: 1, excerptHash: "a".repeat(64) }],
        report: { missingPoints: ["一个前提"], allPoints: ["前提与关系"] },
      },
    },
  ],
  job: {
    state: "complete",
    operationId: ids.operation,
    answerIds: [ids.answer],
    delivery: "returned",
  },
};
const candidate = {
  basis: { sessionId: ids.session, answerId: ids.answer },
};
const history = [
  {
    sessionId: ids.session,
    state: "active",
    updatedAt: session.updatedAt,
    summary: {
      materialVersionId: ids.material,
      materialTitle: "合成资料",
      sourceAvailable: true,
      readOnly: false,
      answeredQuestions: 1,
      totalQuestions: 1,
    },
  },
];

const adapters = {
  client: `
    export class LearningClientError extends Error {}
    export class LearningMutationQueue {}
    export const canUsePrivateLearning = () => true;
    export const createLearningClient = ({signal}) => {
      const read = (kind) => new Promise((resolve, reject) => {
        window.fixture[kind].push({resolve, reject, signal});
      });
      return {
        history: () => read('history'),
        session: () => read('sessions'),
        followups: () => read('candidates'),
      };
    };
  `,
  retained: `
    import {useState} from 'react';
    export {useMemoryRead, useRetainedOperation} from ${JSON.stringify(root + "hooks/use-retained-state.tsx")};
    export function useRetainedState(key, initial) {
      return useState(() => key === 'learning:reports:v1' && window.fixture.cached
        ? {[window.fixture.session.sessionId]: window.fixture.initialReport}
        : initial);
    }
  `,
  cache: `
    let query;
    export function registerResultQuery(account, key, load, notify) {
      const current = {load, notify};
      query = current;
      window.fixture.refreshReport = refreshResultQuery;
      return () => { if(query === current) query = null; };
    }
    export async function refreshResultQuery() {
      const current = query;
      if(!current) return null;
      const value = await current.load();
      if(query === current) current.notify(value);
      return value;
    }
    export function removeResourceResults() {}
    export function readDeviceResult() { return null; }
    export function writeDeviceResult() {}
    export function deviceReadEpoch() { return 0; }
    export function invalidatePrivateReads() {}
  `,
  button: `export function Button({variant, ...props}) { return <button {...props}/>; }`,
  text: `export function StudyText({children}) { return <>{children}</>; }`,
  schedule: `export function ReviewSchedule() { return null; }`,
  style: "",
};

async function fixture(t, surface, cached = false) {
  const bundled = await build({
    stdin: {
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {ContinueLearning} from './app/account/ContinueLearning';
        import {GradingReportPage} from './app/learning/GradingReportPage';
        import {gradingReport, cachedGradingReport} from './lib/learning/report';
        const f = window.fixture;
        f.initialReport = gradingReport(f.session);
        if(!cachedGradingReport({[f.session.sessionId]: f.initialReport},
          f.session.ownerId, f.session.sessionId)) throw Error('Invalid report fixture');
        const principal = {kind: 'account', accountId: f.session.ownerId};
        const app = createRoot(document.getElementById('root'));
        f.unmount = () => app.unmount();
        const route = (name) => (...args) => f.routes.push({name, args});
        app.render(f.surface === 'home'
          ? <ContinueLearning principal={principal} csrfToken='synthetic'
              onResume={route('resume')} onReport={route('report')}
              onHistory={route('history')} onCourses={route('courses')}/>
          : <GradingReportPage principal={principal} csrfToken='synthetic'
              sessionId={f.session.sessionId} onBack={route('back')}
              onFollowup={route('followup')}/>);
      `,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    plugins: [
      {
        name: "synthetic-component-adapters",
        setup(builder) {
          for (const [pattern, name] of [
            [/lib\/learning\/client$/, "client"],
            [/use-retained-state$/, "retained"],
            [/device-result-cache$/, "cache"],
            [/components\/ui\/button$/, "button"],
            [/StudyText$/, "text"],
            [/ReviewSchedule$/, "schedule"],
            [/\.css$/, "style"],
          ]) {
            builder.onResolve({ filter: pattern }, () => ({
              path: name,
              namespace: "fixture",
            }));
          }
          builder.onResolve(
            { filter: /^@\/lib\/learning\/continuation$/ },
            () => ({ path: root + "lib/learning/continuation.ts" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents: adapters[args.path],
            loader: "tsx",
            resolveDir: root,
          }));
        },
      },
    ],
  });
  const server = http.createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script>' +
        `window.fixture = ${JSON.stringify({
          surface,
          cached,
          session,
          history: [],
          sessions: [],
          candidates: [],
          routes: [],
        })};` +
        "</script><script>" +
        bundled.outputFiles[0].text +
        "</script>",
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    ...(existsSync("/usr/bin/chromium")
      ? { executablePath: "/usr/bin/chromium" }
      : {}),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [],
    external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const origin = "http://127.0.0.1:" + server.address().port;
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
  await page.clock.install();
  await page.goto(origin);
  await page.waitForFunction(
    () => typeof window.fixture.unmount === "function",
  );
  return page;
}

async function readCount(page, kind, count) {
  await page.waitForFunction(
    ({ kind, count }) => window.fixture[kind].length === count,
    { kind, count },
  );
}
async function resolve(page, kind, index, value) {
  await page.evaluate(
    ({ kind, index, value }) => window.fixture[kind][index].resolve(value),
    { kind, index, value },
  );
}
async function refreshReport(page, value, index) {
  await page.evaluate(() => {
    void window.fixture.refreshReport();
  });
  await readCount(page, "sessions", index + 1);
  await resolve(page, "sessions", index, value);
}
const questionAction = (page) =>
  page.getByRole("button", { name: "针对这题精细追问", exact: true });

test("home: bounded history read, retry ignores late response, guide stays available", async (t) => {
  const page = await fixture(t, "home");
  await readCount(page, "history", 1);
  await page.locator(".first-use-guide").waitFor();
  await page.clock.fastForward(30001);
  const retry = page.getByRole("button", {
    name: "重新读取最近学习",
    exact: true,
  });
  await retry.waitFor();
  assert.equal(
    await page.evaluate(() => window.fixture.history[0].signal.aborted),
    true,
  );
  await retry.click();
  await readCount(page, "history", 2);
  await resolve(page, "history", 0, []);
  await page.getByText("正在读取最近保存的练习…", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("从一份课程资料开始", { exact: true }).count(),
    0,
  );
  await page.locator(".first-use-guide summary").focus();
  await resolve(page, "history", 1, []);
  await page
    .getByRole("button", { name: "选择课程资料", exact: true })
    .waitFor();
  assert.equal(
    await page.locator(".first-use-guide").evaluate((el) => el.open),
    true,
  );
  assert.equal(
    await page
      .locator(".first-use-guide summary")
      .evaluate((el) => document.activeElement === el),
    true,
  );
  await page.getByRole("button", { name: "选择课程资料", exact: true }).click();
  assert.deepEqual(
    await page.evaluate(() => window.fixture.routes.map((route) => route.name)),
    ["courses"],
  );
  await page.locator(".first-use-guide summary").click();
  await page.waitForFunction(
    () =>
      localStorage.getItem(
        `unnc:first-use-guide:v1:${window.fixture.session.ownerId}`,
      ) === "dismissed",
  );
  await page.reload();
  await readCount(page, "history", 1);
  await resolve(page, "history", 0, []);
  await page
    .getByRole("button", { name: "选择课程资料", exact: true })
    .waitFor();
  assert.equal(
    await page.locator(".first-use-guide").evaluate((el) => el.open),
    false,
  );
});

test("home: session read is bounded, retry restores saved learning, unmount aborts", async (t) => {
  const page = await fixture(t, "home");
  await readCount(page, "history", 1);
  await resolve(page, "history", 0, history);
  await readCount(page, "sessions", 1);
  await page.clock.fastForward(30001);
  await page
    .getByRole("button", { name: "重新读取最近学习", exact: true })
    .click();
  await readCount(page, "history", 2);
  await resolve(page, "history", 1, history);
  await readCount(page, "sessions", 2);
  await resolve(page, "sessions", 0, { ...session, revision: "old-response" });
  await page.getByText("正在读取最近保存的练习…", { exact: true }).waitFor();
  await resolve(page, "sessions", 1, session);
  await page.getByRole("button", { name: "查看批改报告", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.fixture.routes[0].name),
    "report",
  );
  await page.reload();
  await readCount(page, "history", 1);
  await page.evaluate(() => window.fixture.unmount());
  assert.equal(
    await page.evaluate(() => window.fixture.history[0].signal.aborted),
    true,
  );
  await resolve(page, "history", 0, []);
  await page.clock.fastForward(60000);
  assert.equal(await page.locator("#root").innerText(), "");
});

test("report: empty candidates and changed revisions cannot expose a stale action", async (t) => {
  const page = await fixture(t, "report");
  await readCount(page, "sessions", 1);
  await resolve(page, "sessions", 0, session);
  await readCount(page, "candidates", 1);
  assert.equal(await questionAction(page).count(), 0);
  await resolve(page, "candidates", 0, []);
  await page
    .getByText(
      "当前没有已确认可进入的追问，可先回看本轮资料，再核对原答和反馈。",
      { exact: true },
    )
    .waitFor();
  assert.equal(await questionAction(page).count(), 0);
  const second = {
    ...session,
    revision: "77777777-7777-4777-8777-777777777777",
  };
  await refreshReport(page, second, 1);
  await readCount(page, "candidates", 2);
  assert.equal(await questionAction(page).count(), 0);
  const third = {
    ...session,
    revision: "88888888-8888-4888-8888-888888888888",
  };
  await refreshReport(page, third, 2);
  await readCount(page, "candidates", 3);
  await resolve(page, "candidates", 1, [candidate]);
  assert.equal(await questionAction(page).count(), 0);
  await resolve(page, "candidates", 2, [candidate]);
  await questionAction(page).waitFor();
  await page
    .getByRole("button", { name: "从第 1 题开始补练", exact: true })
    .waitFor();
  await questionAction(page).click();
  assert.deepEqual(await page.evaluate(() => window.fixture.routes[0]), {
    name: "followup",
    args: [candidate.basis],
  });
});

test("report: cached read failure has no action; verified retry restores matching action", async (t) => {
  const page = await fixture(t, "report", true);
  await readCount(page, "sessions", 1);
  assert.equal(await questionAction(page).count(), 0);
  await page.evaluate(() =>
    window.fixture.sessions[0].reject(Error("Synthetic read failure")),
  );
  await page
    .getByRole("heading", { name: "批改状态读取中断", exact: true })
    .waitFor();
  assert.equal(await questionAction(page).count(), 0);
  await page.getByRole("button", { name: "重试读取报告", exact: true }).click();
  await readCount(page, "sessions", 2);
  await resolve(page, "sessions", 1, session);
  await readCount(page, "candidates", 1);
  await resolve(page, "candidates", 0, [
    { basis: { ...candidate.basis, answerId: ids.revision } },
  ]);
  assert.equal(await questionAction(page).count(), 0);
  await refreshReport(page, { ...session, revision: ids.operation }, 2);
  await readCount(page, "candidates", 2);
  await resolve(page, "candidates", 1, [candidate]);
  await questionAction(page).waitFor();
});
