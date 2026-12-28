// Actual task UI + production CSS in Chromium, synthetic data/transport only.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";
import { createHash } from "node:crypto";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "task-management-"));
const evidence = process.env.TASK_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const accountId = "bd0b0c39-9133-4111-bae4-9b586eb76a6a";
const courseId = "0ac4d9e8-f758-427f-99bc-1588d2b58cd4";
const secondCourse = "0ac4d9e8-f758-427f-99bc-1588d2b58cd5";
const task = (id, due, completed = false, extra = {}) => ({
  id: "site_" + id,
  title: "合成任务 " + id,
  due,
  completed,
  version: "v1",
  type: "事务",
  course: courseId,
  courses: [courseId],
  courseIds: [courseId],
  savedAt: "2026-10-12T00:00:00Z",
  ...extra,
});
const fixtures = [
  task("overdue", "2026-10-11"),
  task("today", "2026-10-12"),
  task("offset", "2026-10-18T16:30:00Z", false, {
    start: "2026-10-17T16:30:00Z",
  }), // Beijing 19th, within next 7 days.
  task("later", "2026-10-20", false, {
    courseIds: [secondCourse],
    courses: [],
    course: null,
  }),
  task("long", null, false, { title: "长标题LongUnbrokenTitle".repeat(9) }),
  task("unknown", "not-a-date"),
  task("done", "2026-10-10", true),
];
const data = {
  account: { id: accountId },
  userRole: "user",
  today: "2026-10-12",
  storageMode: "cloud",
  taskSync: { authority: "website", schemaReady: true },
  courses: [
    { id: courseId, name: "数学", code: "SYN" },
    { id: secondCourse, name: "语言与文化".repeat(12), code: "LANG" },
  ],
  tasks: fixtures,
};
let browser, server;
const errors = [],
  requests = [],
  calls = [],
  checks = [];
const reviewReads = [];
const reviewOpens = [];
let allowReview = false;
const reviewSource = {
  materialVersionId: "44444444-4444-4444-8444-444444444444",
  setId: "55555555-5555-4555-8555-555555555555",
  setRevision: "v1",
  questionIds: ["Q1"],
};
const reviewOpened = "66666666-6666-4666-8666-666666666666";
const reviewRevision = "77777777-7777-4777-8777-777777777777";
const canonical = (v) =>
  JSON.stringify(
    (function sorted(x) {
      return Array.isArray(x)
        ? x.map(sorted)
        : x && typeof x === "object"
          ? Object.fromEntries(
              Object.entries(x)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, value]) => [k, sorted(value)]),
            )
          : x;
    })(v),
  );
try {
  await build({
    stdin: {
      contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {AccountTasksView} from './app/tasks-view.tsx';
      import {locationDefaults} from './lib/workbench-state.mjs';
      const initial = ${JSON.stringify(data)};
      const principal={kind:'account', accountId:'${accountId}',dataOwner:'${accountId}',capabilities:['own:tasks:write'],grantRevision:'1'};
      function Harness(){
        const [data,setData]=useState(initial);
        const [location,setLocation]=useState({...locationDefaults,view:'tasks'});
        window.controls={
          replace:tasks=>{setData({...initial,tasks});setLocation({...locationDefaults,view:'tasks'});},
          location,
        };
        return <main style={{maxWidth:1120,margin:'0 auto',padding:20}}><AccountTasksView
          data={data} principal={principal} csrfToken={'a'.repeat(64)}
          location={location} navigate={patch=>{setLocation(v=>({...v,...patch}));return true;}}
          onChanged={()=>{}} /></main>;
      }
      createRoot(document.getElementById('root')).render(<Harness/>);`,
      resolveDir: app,
      loader: "tsx",
      sourcefile: "task-management.tsx",
    },
    outfile: path.join(temp, "app.js"),
    bundle: true,
    jsx: "automatic",
    alias: { "@": app },
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const globals = await postcss([tailwind()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  );
  const css = globals.css + fs.readFileSync(path.join(temp, "app.css"), "utf8");
  server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(fs.readFileSync(path.join(temp, "app.js")));
    } else if (req.url === "/app.css") {
      res.setHeader("Content-Type", "text/css");
      res.end(css);
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1080 },
  });
  page.on("pageerror", (error) => errors.push(error.message));
  let reply = null,
    release;
  let sourceOverrides = {};
  let holdSource = false,
    releaseSource;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      requests.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/api/local/v2/learning/review-attempt")
      return route.fulfill({ status: 200, json: { sessionId: null } });
    if (url.pathname === "/api/local/v2/learning/review-target") {
      reviewReads.push({
        sessionId: url.searchParams.get("sessionId"),
        answerId: url.searchParams.get("answerId"),
      });
      return route.fulfill(
        allowReview
          ? { status: 200, json: { source: reviewSource } }
          : { status: 403, json: { error: "denied" } },
      );
    }
    if (url.pathname === "/api/local/v2/learning/open") {
      const input = route.request().postDataJSON();
      reviewOpens.push(input);
      const { contractVersion, ...payload } = input;
      return route.fulfill({
        status: 200,
        json: {
          contractVersion,
          receipt: {
            status: "saved",
            operationId: input.operationId,
            requestHash: createHash("sha256")
              .update(canonical(payload))
              .digest("hex"),
            sessionId: reviewOpened,
            revision: reviewRevision,
          },
          session: {
            ownerId: accountId,
            sessionId: reviewOpened,
            revision: reviewRevision,
            mode: "recall",
            source: {
              selection: reviewSource,
              fingerprint: "a".repeat(64),
              questions: [
                {
                  questionId: "Q1",
                  prompt: "Synthetic question",
                  sources: [{ page: 1, excerptHash: "b".repeat(64) }],
                },
              ],
            },
            answers: [],
            job: null,
            state: "active",
            createdAt: "2026-10-29T00:00:00.000Z",
            updatedAt: "2026-10-29T00:00:00.000Z",
            archivedAt: null,
            retentionUntil: null,
          },
        },
      });
    }
    if (url.pathname === "/api/local/tasks/detail") {
      const task =
        sourceOverrides[url.searchParams.get("id")] ??
        fixtures.find((t) => t.id === url.searchParams.get("id"));
      const sourceReply = {
        status: 200,
        json: {
          ownerId: accountId,
          task,
          source: {
            url: null,
            state: "ready",
            materials:
              task?.id === "site_today"
                ? [
                    {
                      materialVersionId: secondCourse,
                      courseId,
                      filename: "synthetic.pdf",
                      originalId: accountId,
                      pages: [2, 4],
                      unavailable: false,
                    },
                  ]
                : [],
          },
          body: { state: "unavailable", blocks: [], warnings: [] },
          readOnly: true,
        },
      };
      if (holdSource)
        return new Promise((resolve) => {
          releaseSource = async () => {
            await route.fulfill(sourceReply);
            resolve();
          };
        });
      return route.fulfill(sourceReply);
    }
    if (url.pathname !== "/api/local/v2/tasks/save") return route.continue();
    const input = route.request().postDataJSON();
    calls.push(input);
    await new Promise((resolve) => {
      release = resolve;
    });
    const response = reply || {
      status: 200,
      json: {
        saved: true,
        operationId: input.opId,
        task: {
          ...fixtures.find((t) => t.id === input.pageId),
          ...input.patch,
          version: "saved-" + calls.length,
          savedAt: "2026-10-12T01:00:00Z",
        },
      },
    };
    if (
      response.status === 200 &&
      response.json?.saved &&
      response.json?.task?.id
    )
      sourceOverrides[response.json.task.id] = response.json.task;
    await route.fulfill(response);
  });
  const card = (id) =>
    page.locator(`.task-center-card:has([data-task-open="site_${id}"])`);
  const reset = async (tasks = fixtures) => {
    sourceOverrides = {};
    holdSource = false;
    reply = null;
    await page.reload();
    await page.waitForFunction(() => !!window.controls);
    if (tasks !== fixtures)
      await page.evaluate((tasks) => window.controls.replace(tasks), tasks);
    await page.locator(".tasks-view").waitFor();
  };
  const shot = async (name) => {
    await page.evaluate(() =>
      Promise.all(
        document.getAnimations().map((a) => a.finished.catch(() => {})),
      ),
    );
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, name + ".png"),
        fullPage: name !== "mobile-detail" && name !== "desktop-notes-source",
      });
  };
  const fit = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "no document overflow",
    );
  await page.goto(origin);
  await page.locator(".task-center-card").first().waitFor();
  assert.match(
    await page.locator(".task-center-card[data-next]").innerText(),
    /overdue/,
  );
  assert.equal(
    await page
      .getByRole("region", { name: "临近截止", exact: true })
      .locator(".task-center-card")
      .count(),
    3,
  );
  assert.equal(
    await page
      .getByRole("region", { name: "之后安排", exact: true })
      .locator(".task-center-card")
      .count(),
    1,
  );
  assert.equal(
    await page
      .getByRole("region", { name: "无截止日期", exact: true })
      .locator(".task-center-card")
      .count(),
    2,
  );
  assert.match(await card("offset").innerText(), /2026-10-19 00:30/);
  await fit();
  await shot("desktop-list");
  await card("offset")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  assert.match(await page.getByRole("dialog").innerText(), /2026-10-18 00:30/);
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await card("today")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  assert.match(await page.getByRole("dialog").innerText(), /已保存/);
  await page.getByRole("button", { name: "查看正文与来源" }).click();
  assert.equal(
    await page.evaluate(() => window.controls.location.troute),
    "site_today",
  );
  await page.getByRole("button", { name: "看板", exact: true }).click();
  assert.equal(await page.locator(".task-board .task-group").count(), 3);
  assert.equal(
    await page
      .getByRole("button", { name: "看板", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await fit();
  await shot("desktop-board");
  await page.getByLabel("任务课程筛选").selectOption(secondCourse);
  assert.equal(await page.locator(".task-center-card").count(), 1);
  assert.match(await card("later").innerText(), /later/);
  await page.getByLabel("任务搜索").fill("不存在");
  await page
    .getByText("没有匹配任务。可调整课程、完成状态或搜索条件。", {
      exact: true,
    })
    .waitFor();
  assert.equal(await page.locator(".task-center-card").count(), 0);
  checks.push("真实截止分组、时区、长标题、轻量详情、列表/看板与组合筛选");

  await reset();
  await page.getByLabel("任务完成状态").selectOption("all");
  assert.equal(await card("done").isVisible(), true);
  await page.locator(".task-completed summary").click();
  assert.equal(await card("done").isVisible(), false);
  await page.getByLabel("任务完成状态").selectOption("open");
  await card("overdue")
    .getByRole("button", { name: "完成", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  assert.match(await card("overdue").innerText(), /正在保存/);
  assert.match(
    await page.locator(".task-center-card[data-next]").innerText(),
    /overdue/,
  );
  reply = { status: 503, json: { error: "合成保存失败，请重试" } };
  release();
  await page.getByRole("alert").waitFor();
  assert.equal(await card("overdue").isVisible(), true);
  reply = null;
  await card("overdue")
    .getByRole("button", { name: "完成", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  release();
  await page.getByText(/“合成任务 overdue”已完成/).waitFor();
  assert.equal(await card("overdue").count(), 0);
  assert.match(
    await page.locator(".task-center-card[data-next]").innerText(),
    /today/,
  );
  assert.deepEqual(calls[0], calls[1], "same operation retries after failure");
  await page.getByRole("button", { name: /查看已完成/ }).click();
  assert.equal(await card("overdue").isVisible(), true);
  await page.getByRole("button", { name: "看板", exact: true }).click();
  assert.equal(await page.locator(".task-board .task-group").count(), 3);
  assert.equal(await page.locator(".task-board .task-center-card").count(), 2);
  await card("overdue")
    .getByRole("button", { name: "重新打开", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  release();
  await page.getByText(/“合成任务 overdue”已重新打开/).waitFor();
  await page.getByLabel("任务完成状态").selectOption("open");
  await card("overdue")
    .getByRole("button", { name: "完成", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  assert.equal(calls[2].baseVersion, "saved-2");
  assert.equal(
    calls[3].baseVersion,
    "saved-3",
    "fast follow-up uses latest confirmed version while parent read is stale",
  );
  release();
  await page.getByText(/“合成任务 overdue”已完成/).waitFor();
  assert.equal(await card("overdue").count(), 0);
  checks.push(
    "完成等待确认、失败不丢任务、同请求重试、确认后下一项、已完成收起及可查",
  );

  for (const view of ["列表", "看板"]) {
    await reset();
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.getByLabel("任务课程筛选").selectOption(courseId);
    await page.getByLabel("任务搜索").fill("合成任务");
    const start = calls.length;
    await card("overdue")
      .getByRole("button", { name: "移入回收站", exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await page.waitForFunction(() =>
      document.querySelector('[aria-busy="true"]'),
    );
    assert.equal(calls.length, start + 1, "double click creates one request");
    assert.equal(
      await card("overdue")
        .getByRole("button", { name: "正在移入回收站…", exact: true })
        .isDisabled(),
      true,
    );
    reply = { status: 503, json: { error: "合成删除失败，请重试" } };
    release();
    await card("overdue")
      .getByText("合成删除失败，请重试", { exact: true })
      .waitFor();
    assert.equal(
      await card("overdue").isVisible(),
      true,
      "failed removal retains original row",
    );
    reply = null;
    await card("overdue")
      .getByRole("button", { name: "移入回收站", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelector('[aria-busy="true"]'),
    );
    assert.deepEqual(
      calls[start + 1],
      calls[start],
      "deletion retry retains request UUID and version",
    );
    assert.deepEqual(calls[start].patch, { archived: true });
    release();
    await page.getByText(/“合成任务 overdue”已移入回收站/).waitFor();
    assert.equal(await card("overdue").count(), 0);
    assert.equal(await page.getByLabel("任务课程筛选").inputValue(), courseId);
    assert.equal(await page.getByLabel("任务搜索").inputValue(), "合成任务");
    await page
      .getByRole("button", { name: "回收站（1）", exact: true })
      .click();
    await card("overdue")
      .getByRole("button", { name: "详情", exact: true })
      .click();
    assert.match(
      await page.getByRole("dialog").innerText(),
      /已移入回收站 · 可恢复/,
    );
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "恢复", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByText("正在保存…", { exact: true })
      .waitFor();
    release();
    await page.getByText(/“合成任务 overdue”已恢复/).waitFor();
    assert.equal(
      await page.getByRole("dialog").count(),
      1,
      "detail stays open across restoration",
    );
    assert.equal(
      (await page.getByRole("dialog").innerText()).includes(
        "已移入回收站 · 可恢复",
      ),
      false,
    );
    await page.getByRole("button", { name: "关闭任务详情" }).click();
    await page.getByRole("button", { name: "返回任务", exact: true }).click();
    assert.equal(await card("overdue").isVisible(), true);
  }
  await reset();
  const beforeUncertain = calls.length;
  await card("today")
    .getByRole("button", { name: "移入回收站", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  reply = {
    status: 202,
    json: {
      saved: true,
      operationId: calls.at(-1).opId,
      task: {
        ...fixtures[1],
        archived: true,
        version: "unconfirmed",
        savedAt: "2026-10-12T01:00:00Z",
      },
    },
  };
  release();
  await card("today")
    .getByText(/尚未确认本次保存/)
    .waitFor();
  assert.equal(await card("today").isVisible(), true);
  reply = null;
  await card("today")
    .getByRole("button", { name: "移入回收站", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  assert.deepEqual(calls.at(-1), calls[beforeUncertain]);
  release();
  await page.getByText(/“合成任务 today”已移入回收站/).waitFor();
  checks.push(
    "列表/看板删除即时反馈、防重、失败原项恢复及同 UUID 重试，保留课程/搜索，详情中恢复保持状态；202 不假确认",
  );

  for (const field of ["completed", "archived"]) {
    await reset();
    const start = calls.length;
    const button = page
      .locator(".task-center-card[data-next]")
      .getByRole("button", {
        name: field === "completed" ? "完成" : "移入回收站",
        exact: true,
      });
    await button.evaluate((button) => {
      button.click();
      button.click();
    });
    await page.waitForFunction(() =>
      document.querySelector('[aria-busy="true"]'),
    );
    assert.equal(calls.length, start + 1);
    assert.equal(await card("overdue").getAttribute("aria-busy"), "true");
    reply = { status: 503, json: { error: "推荐卡保存失败" } };
    release();
    await page.getByRole("alert").waitFor();
    assert.match(
      await page.locator(".task-center-card[data-next]").innerText(),
      /overdue/,
    );
    reply = null;
    await button.click();
    await page.waitForFunction(() =>
      document.querySelector('[aria-busy="true"]'),
    );
    assert.deepEqual(calls[start], calls[start + 1]);
    release();
    await card("overdue").waitFor({ state: "detached" });
    assert.match(
      await page.locator(".task-center-card[data-next]").innerText(),
      /today/,
    );
    if (field === "archived") {
      await page
        .getByRole("button", { name: "回收站（1）", exact: true })
        .click();
      assert.equal(await card("overdue").isVisible(), true);
    }
  }
  checks.push(
    "顶部推荐卡完成/删除复用同一条任务、防重、失败保留、确认后推进与可恢复",
  );

  await reset();
  holdSource = true;
  await card("today")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "任务备注", exact: true })
    .fill("复习第2页，再核对定义。\n保留第二行");
  const start = calls.length;
  await page.waitForFunction(
    () =>
      document.querySelector(".task-quick-notes button")?.disabled === false,
  );
  await dialog
    .getByRole("button", { name: "保存备注", exact: true })
    .evaluate((button) => {
      button.click();
      button.click();
    });
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] textarea')?.disabled,
  );
  assert.equal(calls.length, start + 1);
  assert.deepEqual(calls.at(-1).patch, {
    notes: "复习第2页，再核对定义。\n保留第二行",
  });
  reply = { status: 503, json: { error: "合成备注保存失败" } };
  release();
  await dialog.getByRole("alert").waitFor();
  assert.equal(
    await dialog
      .getByRole("textbox", { name: "任务备注", exact: true })
      .inputValue(),
    "复习第2页，再核对定义。\n保留第二行",
  );
  reply = null;
  await dialog.getByRole("button", { name: "重试保存", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] textarea')?.disabled,
  );
  assert.deepEqual(calls[start], calls[start + 1]);
  release();
  await dialog.getByText("备注已保存。", { exact: true }).waitFor();
  await releaseSource();
  holdSource = false;
  await dialog
    .getByRole("link", { name: "在课程中查看", exact: true })
    .waitFor();
  assert.equal(
    await dialog
      .getByRole("link", { name: "打开原资料：synthetic.pdf" })
      .getAttribute("href"),
    `/api/local/v2/materials/original?originalId=${accountId}#page=2`,
  );
  assert.equal(
    await dialog
      .getByRole("textbox", { name: "任务备注", exact: true })
      .inputValue(),
    "复习第2页，再核对定义。\n保留第二行",
    "late source detail cannot overwrite saved notes",
  );
  assert.match(
    await dialog.getByRole("region", { name: "任务来源" }).innerText(),
    /第 2 页、第 4 页/,
  );
  assert.ok(
    (
      await dialog
        .getByRole("link", { name: "在课程中查看", exact: true })
        .getAttribute("href")
    ).includes(secondCourse),
  );
  await shot("desktop-notes-source");
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await card("today")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  await dialog
    .getByRole("link", { name: "在课程中查看", exact: true })
    .waitFor();
  assert.match(
    await dialog
      .getByRole("textbox", { name: "任务备注", exact: true })
      .inputValue(),
    /复习第2页/,
  );
  await dialog
    .getByRole("textbox", { name: "任务备注", exact: true })
    .fill("未保存的备注");
  page.once("dialog", (message) => message.dismiss());
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  assert.equal(
    await dialog.isVisible(),
    true,
    "cancel discard retains note draft",
  );
  await dialog.getByRole("button", { name: "保存备注", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] textarea')?.disabled,
  );
  reply = { status: 409, json: { error: "任务已更新，请核对最新内容" } };
  release();
  await dialog.getByRole("alert").waitFor();
  assert.equal(
    await dialog
      .getByRole("textbox", { name: "任务备注", exact: true })
      .inputValue(),
    "未保存的备注",
  );
  page.once("dialog", (message) => message.accept());
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await card("today")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  await dialog.getByRole("link", { name: "在课程中查看", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.controls.location.view),
    "courses",
  );
  assert.equal(
    await page.evaluate(() => window.controls.location.mid),
    secondCourse,
  );
  assert.equal(
    await page.evaluate(() => window.controls.location.course),
    courseId,
  );
  checks.push(
    "备注真实保存接口、防重/失败同请求重试、冲突保留草稿、关闭保护、迟到来源不覆盖备注；真实来源名称/位置/跳转",
  );

  await reset();
  await card("today")
    .getByRole("button", { name: "详情", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "任务备注", exact: true })
    .fill("同时保存的备注");
  await dialog.getByRole("button", { name: "编辑任务", exact: true }).click();
  assert.equal(await page.getByRole("dialog").count(), 1);
  await dialog.getByLabel("任务名称", { exact: true }).fill("同时保存的标题");
  const update = page.waitForRequest((request) =>
    request.url().endsWith("/api/local/v2/tasks/save"),
  );
  await dialog.getByRole("button", { name: "保存任务", exact: true }).click();
  const patch = (await update).postDataJSON().patch;
  assert.equal(patch.notes, "同时保存的备注");
  assert.equal(patch.title, "同时保存的标题");
  release();
  await dialog.waitFor({ state: "hidden" });
  checks.push("详情内同次保存备注与任务字段");

  const many = Array.from({ length: 29 }, (_, i) =>
    task(
      "many" + i,
      i % 3 === 0 ? null : "2026-10-" + String(13 + (i % 12)).padStart(2, "0"),
    ),
  );
  for (const view of ["列表", "看板"]) {
    await reset(many);
    await page.getByRole("button", { name: view, exact: true }).click();
    const seen = [];
    for (let i = 0; i < 3; i++) {
      seen.push(
        ...(await page
          .locator(".task-center-title")
          .evaluateAll((elements) => elements.map((e) => e.dataset.taskOpen))),
      );
      if (i < 2)
        await page
          .getByRole("navigation", { name: "任务分页", exact: true })
          .getByRole("button", { name: "下一页" })
          .click();
    }
    assert.equal(new Set(seen).size, 29);
    assert.equal(seen.length, 29);
    await page.getByLabel("任务搜索").fill("合成任务 many28");
    await page.getByLabel("任务搜索").blur();
    await page.waitForFunction(
      () => document.querySelectorAll(".task-center-title").length === 1,
    );
    assert.equal(await page.locator(".task-center-title").count(), 1);
    assert.equal(await page.evaluate(() => window.controls.location.tpage), 1);
  }
  await reset(
    Array.from({ length: 13 }, (_, i) => task("page" + i, "2026-10-13")),
  );
  await page
    .getByRole("navigation", { name: "任务分页", exact: true })
    .getByRole("button", { name: "下一页" })
    .click();
  // The transport returns this synthetic task's matching durable acknowledgement.
  const lastTask = task("page12", "2026-10-13");
  await card("page12")
    .getByRole("button", { name: "移入回收站", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('[aria-busy="true"]'),
  );
  reply = {
    status: 200,
    json: {
      saved: true,
      operationId: calls.at(-1).opId,
      task: {
        ...lastTask,
        archived: true,
        version: "removed-last-page",
        savedAt: "2026-10-12T01:00:00Z",
      },
    },
  };
  release();
  await page.getByText(/“合成任务 page12”已移入回收站/).waitFor();
  assert.equal(await page.evaluate(() => window.controls.location.tpage), 1);
  assert.equal(await page.locator(".task-center-card").count(), 12);
  reply = null;
  checks.push("删除末页最后一项自动回到有效页，其他任务不丢失");
  await reset(
    Array.from({ length: 25 }, (_, i) => task("done" + i, null, true)),
  );
  await page.getByLabel("任务完成状态").selectOption("all");
  const doneSeen = [];
  for (let i = 0; i < 3; i++) {
    doneSeen.push(
      ...(await page
        .locator(".task-center-title")
        .evaluateAll((elements) => elements.map((e) => e.dataset.taskOpen))),
    );
    if (i < 2)
      await page
        .getByRole("navigation", { name: "已完成任务分页" })
        .getByRole("button", { name: "下一页" })
        .click();
  }
  assert.equal(new Set(doneSeen).size, 25);
  checks.push(
    "29 项待办在两种视图跨页不重不漏、筛选重置页码、25 项完成记录独立分页",
  );

  const reviewSession = "11111111-1111-4111-8111-111111111111";
  const reviewAnswer = "22222222-2222-4222-8222-222222222222";
  await reset([
    task("linked", null, false, {
      reviewLink: {
        version: 1,
        materialVersionId: accountId,
        setId: courseId,
        setRevision: "v1",
        questionId: "Q1",
        sessionId: reviewSession,
        answerId: reviewAnswer,
      },
    }),
  ]);
  assert.equal(
    await card("linked")
      .getByRole("button", { name: "完成", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await card("linked")
      .getByRole("button", { name: "编辑", exact: true })
      .count(),
    0,
  );
  await card("linked")
    .getByRole("button", { name: "查看复习安排", exact: true })
    .click();
  await page.getByRole("button", { name: "开始复习", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "复习暂未开启" }).waitFor();
  assert.deepEqual(reviewReads, [
    { sessionId: reviewSession, answerId: reviewAnswer },
  ]);
  allowReview = true;
  await page.getByRole("button", { name: "开始复习", exact: true }).click();
  await page.waitForFunction(
    (id) =>
      window.controls.location.psid === id &&
      window.controls.location.view === "practice",
    reviewOpened,
  );
  await page.evaluate(
    (tasks) => window.controls.replace(tasks),
    [
      task("linked", null, false, {
        reviewLink: {
          version: 1,
          materialVersionId: accountId,
          setId: courseId,
          setRevision: "v1",
          questionId: "Q1",
          sessionId: reviewSession,
          answerId: reviewAnswer,
        },
      }),
    ],
  );
  await card("linked")
    .getByRole("button", { name: "查看复习安排", exact: true })
    .click();
  await page.getByRole("button", { name: "开始复习", exact: true }).click();
  await page.waitForFunction(
    (id) =>
      window.controls.location.psid === id &&
      window.controls.location.view === "practice",
    reviewOpened,
  );
  assert.equal(reviewOpens.length, 2);
  assert.deepEqual(reviewOpens[0], reviewOpens[1]);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  checks.push(
    "精确复习关联的卡片入口使用原会话及答案，拒绝访问提示且重复开启复用会话",
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await reset();
  await fit();
  await shot("mobile-list");
  await page.getByRole("button", { name: "看板", exact: true }).click();
  await fit();
  await shot("mobile-board");
  await card("long").getByRole("button", { name: "详情", exact: true }).click();
  await fit();
  await shot("mobile-detail");
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await page.getByRole("button", { name: "日历", exact: true }).click();
  await page.getByRole("button", { name: "转到列表查看" }).click();
  await page.getByRole("region", { name: "无截止日期", exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 700 });
  await fit();
  await reset([]);
  await page
    .getByText("还没有任务。选择「新增任务」安排第一项待办。", {
      exact: true,
    })
    .waitFor();
  checks.push(
    "390px 列表/看板/长标题详情真实像素、320px 无横向溢出、日历无日期入口、空状态",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log(
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        errors,
        externalRequests: requests,
        evidence,
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
