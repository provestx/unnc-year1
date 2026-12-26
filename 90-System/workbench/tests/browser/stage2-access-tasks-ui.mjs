// Real AccountTasksView/TasksView in Chromium with synthetic /me and owner data.
// POST transport is intercepted locally; no Worker/D1, real account or model.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(path.join(app, "package.json"));
const { build } = require("esbuild");
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const temporary = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-account-tasks-ui-"),
);
fs.chmodSync(temporary, 0o700);
const accountA = "bd0b0c39-9133-4111-bae4-9b586eb76a6a";
const accountB = "6eea7a93-31d5-4d7f-a229-ad07b2b04bf6";
const courseId = "0ac4d9e8-f758-427f-99bc-1588d2b58cd4";
const csrfA = "a".repeat(64);
const csrfB = "b".repeat(64);
const savePath = "/api/local/v2/tasks/save";
const bundle = path.join(temporary, "app.js");
const results = [];
const errors = [];
const expectedHttpFailures = [];
const unexpectedNetwork = [];
let server;
let browser;

function fixtureTask(accountId, suffix = "existing") {
  return {
    id: "site_" + suffix + "_" + (accountId === accountA ? "a" : "b"),
    title: accountId === accountA ? "账号 A 的已有任务" : "账号 B 的已有任务",
    type: "事务",
    due: "2026-10-20",
    start: null,
    next: "",
    notion: "",
    course: courseId,
    courseIds: [courseId],
    courses: [courseId],
    optional: false,
    completed: false,
    verified: true,
    overdue: false,
    withinWeek: true,
    changed: false,
    version: "existing-v1",
    savedAt: "2026-10-12T00:00:00Z",
  };
}
function mePrincipal(accountId = accountA, grantRevision = "grant-1") {
  return {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: accountId === accountA ? "SyntheticA" : "SyntheticB",
    role: "user",
    capabilities: ["own:tasks:write"],
    grantRevision,
  };
}
function ownerData(accountId = accountA) {
  return {
    account: {
      id: accountId,
      username: accountId === accountA ? "SyntheticA" : "SyntheticB",
    },
    userRole: "user",
    accountPreview: true,
    previewDisabled: ["tasks-write"],
    storageMode: "cloud",
    today: "2026-10-12",
    end: "2026-10-18",
    week: "Week03",
    readAt: "2026-10-12T00:00:00Z",
    project: "Synthetic Stage 2",
    recordings: null,
    taskSync: {
      authority: "website",
      schemaReady: true,
      configured: false,
      pending: 0,
      failed: 0,
    },
    courses: [
      {
        id: courseId,
        name: "合成课程",
        code: "SYN",
        semester: "semester_1",
        dir: "",
        notion: null,
        files: [],
        questions: 0,
        due: 0,
        mastery: {},
      },
    ],
    tasks: [fixtureTask(accountId)],
    questions: [],
    sessions: [],
    feedback: [],
    sync: {
      notionReadAt: null,
      notionComplete: false,
      notionTotal: 0,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
  };
}
await build({
  stdin: {
    contents: `import React, {useCallback, useLayoutEffect, useState} from "react";
      import {createRoot} from "react-dom/client";
      import {AccountTasksView} from "./app/account/tasks-view.tsx";
      import {TasksView} from "./app/tasks-view.tsx";
      import {locationDefaults} from "./lib/workbench-state.mjs";
      const accounts = ${JSON.stringify({ a: accountA, b: accountB })};
      const data = ${JSON.stringify({ [accountA]: ownerData(accountA), [accountB]: ownerData(accountB) })};
      const principals = ${JSON.stringify({ [accountA]: mePrincipal(accountA), [accountB]: mePrincipal(accountB) })};
      window.synthetic = {changed: [], leave: [], persistence: [],
        serverTasks: Object.fromEntries(Object.entries(data).map(([id, value]) => [id, value.tasks]))};
      const nativeFetch = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const response = await nativeFetch(input, window.synthetic.ignoreAbort
          ? {...options, signal:undefined} : options);
        if (String(input) === "${savePath}" && window.synthetic.delayDecode) {
          const json = response.json.bind(response);
          response.json = async () => {
            const value = await json();
            return new Promise(resolve => {
              window.synthetic.finishDecode = () => resolve(value);
            });
          };
        }
        return response;
      };
      for (const method of ["setItem", "removeItem", "clear"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          window.synthetic.persistence.push(method); return original.apply(this, args);
        };
      }
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (...args) => {
        window.synthetic.persistence.push("indexedDB.open"); return open(...args);
      };
      function Harness() {
        const [session, setSession] = useState({
          data: data[accounts.a], principal: principals[accounts.a], csrfToken: "${csrfA}", legacy: false,
        });
        const [location, setLocation] = useState({...locationDefaults, view:"tasks", tshow:"all"});
        const actor = session.data.account.id;
        const onChanged = useCallback(() => {
          window.synthetic.changed.push(actor);
          setSession(previous => previous.data.account.id === actor
            ? {...previous, data: {...previous.data, tasks: window.synthetic.serverTasks[actor]}}
            : previous);
        }, [actor]);
        const navigate = useCallback(patch => {
          setLocation(previous => ({...previous, ...patch})); return true;
        }, []);
        const onConfirmLeave = useCallback(message => {
          window.synthetic.leave.push(message); return true;
        }, []);
        useLayoutEffect(() => {
          window.controls = {
            switchAccount: () => setSession({data:data[accounts.b], principal:principals[accounts.b], csrfToken:"${csrfB}", legacy:false}),
            legacyUser: () => setSession(previous => ({...previous, legacy:true})),
            revoke: () => setSession(previous => ({...previous, principal:{...previous.principal, capabilities:[], grantRevision:"grant-2"}})),
            missingCsrf: () => setSession(previous => ({...previous, csrfToken:null})),
            invalidCsrf: () => setSession(previous => ({...previous, csrfToken:"invalid"})),
            missingPrincipal: () => setSession(previous => ({...previous, principal:null})),
            mismatchedOwner: () => setSession(previous => ({...previous, data:data[accounts.b]})),
            preview: () => setSession(previous => ({...previous, data:{...previous.data, userRole:"preview"}})),
            storageUnavailable: () => setSession(previous => ({...previous, data:{...previous.data, taskSync:{...previous.data.taskSync, schemaReady:false}}})),
          };
        }, []);
        const props = {data:session.data, location, navigate, onChanged, onConfirmLeave};
        return session.legacy ? <TasksView key="legacy-user" {...props}/>
          : <AccountTasksView {...props} principal={session.principal} csrfToken={session.csrfToken}/>;
      }
      createRoot(document.getElementById("root")).render(<React.StrictMode><Harness/></React.StrictMode>);`,
    sourcefile: "synthetic-account-tasks.tsx",
    loader: "tsx",
    resolveDir: app,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: bundle,
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"development"' },
});

try {
  const script = fs.readFileSync(bundle);
  const css = fs.readFileSync(path.join(temporary, "app.css"));
  server = http.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/app.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(script);
    } else if (request.url === "/app.css") {
      response.setHeader("Content-Type", "text/css");
      response.end(css);
    } else if (request.url === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{font:16px sans-serif;margin:24px}button{padding:8px} .task-editor{position:fixed;inset:5vh auto auto 50%;transform:translateX(-50%);background:white;z-index:20;padding:20px;border:1px solid #999;max-height:85vh;overflow:auto;width:min(540px,85vw)}[data-slot=dialog-overlay]{position:fixed;inset:0;z-index:10;background:#0006}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  const editor = (page) => page.locator(".task-editor");
  const save = (page) => editor(page).getByRole("button", { name: /保存/ });
  const changed = (page) => page.evaluate(() => window.synthetic.changed);
  const expectRetained = async (page, title) => {
    await editor(page).getByRole("alert").waitFor();
    assert.equal(
      await page.getByLabel("任务名称", { exact: true }).inputValue(),
      title,
    );
    assert.deepEqual(await changed(page), []);
    assert.equal(
      (await page.locator("body").textContent()).includes(
        `“${title}”已保存到网站。`,
      ),
      false,
    );
  };
  const newEditor = async (page, title) => {
    await page.getByRole("button", { name: "新增任务", exact: true }).click();
    await editor(page).waitFor();
    await page.getByLabel("任务名称", { exact: true }).fill(title);
    await page.getByLabel("任务课程", { exact: true }).selectOption(courseId);
    await page.getByLabel("任务截止", { exact: true }).fill("2026-10-18");
  };
  async function scenario(name, run) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const calls = [],
      plans = [],
      pending = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const expected = message
        .text()
        .match(
          /^Failed to load resource: the server responded with a status of (403|503) \(/,
        );
      if (expected && message.location().url === origin + savePath) {
        // Chromium emits this for the two deliberately injected HTTP failures.
        // Keep and assert the exact count/status separately from app errors.
        expectedHttpFailures.push(Number(expected[1]));
      } else errors.push(message.text());
    });
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin === origin && url.pathname === savePath) {
        const input = request.postDataJSON();
        const plan = plans.shift() || {};
        const index =
          calls.push({
            method: request.method(),
            path: url.pathname,
            csrf: request.headers()["x-workbench-csrf"],
            input,
          }) - 1;
        const respond = async () => {
          if (plan.networkFailure) return route.abort("failed");
          const status = plan.status || 200;
          const task = {
            ...fixtureTask(accountA),
            ...input.patch,
            id: input.kind === "create" ? "site_" + input.opId : input.pageId,
            version: "synthetic-saved-v2",
            savedAt: "2026-10-12T12:00:00Z",
          };
          const reply = { saved: true, operationId: input.opId, task };
          if (plan.receipt === "operation")
            reply.operationId = "mismatched-operation";
          if (plan.receipt === "target") reply.task.id = "site_other_target";
          if (plan.receipt === "fields")
            reply.task.title = "server returned different title";
          if (plan.receipt === "missing") delete reply.task.savedAt;
          if (status >= 400) {
            await route.fulfill({
              status,
              contentType: "application/json",
              body: JSON.stringify({
                error: {
                  code: "UNAVAILABLE",
                  retryable: true,
                  requestId: "synthetic-failure",
                },
              }),
            });
            return;
          }
          if (!plan.receipt && [200, 201].includes(status)) {
            await page.evaluate(
              ({ task, csrf, csrfB, accountA, accountB }) => {
                const actor = csrf === csrfB ? accountB : accountA;
                const existing = window.synthetic.serverTasks[actor].filter(
                  (value) => value.id !== task.id,
                );
                window.synthetic.serverTasks[actor] = [...existing, task];
              },
              {
                task,
                csrf: request.headers()["x-workbench-csrf"],
                csrfB,
                accountA,
                accountB,
              },
            );
          }
          await route.fulfill({
            status,
            contentType: "application/json",
            body: JSON.stringify(reply),
          });
        };
        if (plan.delay) pending[index] = respond;
        else await respond();
        return;
      }
      if (
        url.origin === origin &&
        ["/", "/app.js", "/app.css"].includes(url.pathname)
      )
        return route.continue();
      unexpectedNetwork.push({ method: request.method(), path: url.pathname });
      return route.abort();
    });
    const release = async (index) => {
      assert.equal(typeof pending[index], "function");
      await pending[index]();
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    };
    try {
      await page.goto(origin);
      await page.waitForFunction(() => Boolean(window.controls));
      await run({ page, calls, plans, release });
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.persistence),
        [],
      );
      assert.equal(await page.evaluate(() => localStorage.length), 0);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
      for (const call of calls) {
        assert.equal(call.method, "POST");
        assert.equal(call.path, savePath);
        assert.ok([csrfA, csrfB].includes(call.csrf));
        assert.equal(Object.hasOwn(call.input, "owner"), false);
        assert.equal(Object.hasOwn(call.input, "accountId"), false);
        assert.equal(Object.hasOwn(call.input, "capabilities"), false);
      }
      results.push({ name, passed: true, writes: calls.length });
    } finally {
      await context.close();
    }
  }

  await scenario(
    "explicit create uses only v2 POST, CSRF and matching receipt",
    async ({ page, calls, plans }) => {
      assert.equal(calls.length, 0);
      assert.equal(
        await page
          .getByRole("button", { name: "新增任务", exact: true })
          .isEnabled(),
        true,
      );
      await newEditor(page, "合成 UUID 账户新增任务");
      assert.equal(calls.length, 0);
      plans.push({ status: 201 });
      await save(page).click();
      await page
        .getByText("“合成 UUID 账户新增任务”已保存到网站。", { exact: true })
        .waitFor();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].csrf, csrfA);
      assert.equal(calls[0].input.kind, "create");
      assert.match(calls[0].input.opId, /^[a-f0-9-]{36}$/);
      assert.deepEqual(calls[0].input.patch, {
        title: "合成 UUID 账户新增任务",
        due: "2026-10-18",
        start: null,
        courseIds: [courseId],
        type: "事务",
        optional: false,
      });
      assert.deepEqual(await changed(page), [accountA]);
      assert.equal(await editor(page).count(), 0);
    },
  );

  for (const receipt of ["operation", "target", "fields", "missing"]) {
    await scenario(
      `mismatched ${receipt} receipt keeps input and never confirms saved`,
      async ({ page, calls, plans }) => {
        const title = "需核对回执的合成任务";
        await newEditor(page, title);
        plans.push({ receipt });
        await save(page).click();
        await expectRetained(page, title);
        assert.equal(
          await page.getByLabel("任务课程", { exact: true }).inputValue(),
          courseId,
        );
        assert.equal(
          await page.getByLabel("任务截止", { exact: true }).inputValue(),
          "2026-10-18",
        );
        plans.push({});
        await save(page).click();
        await page
          .getByText(`“${title}”已保存到网站。`, { exact: true })
          .waitFor();
        assert.equal(calls.length, 2);
        assert.deepEqual(
          calls[1].input,
          calls[0].input,
          "retry keeps the original operation and content",
        );
      },
    );
  }

  await scenario(
    "202 acceptance is not saved and original operation is reused",
    async ({ page, calls, plans }) => {
      const title = "仅接受尚未保存的合成任务";
      await newEditor(page, title);
      plans.push({ status: 202 });
      await save(page).click();
      await expectRetained(page, title);
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).isDisabled(),
        true,
      );
      plans.push({});
      await save(page).click();
      await page
        .getByText(`“${title}”已保存到网站。`, { exact: true })
        .waitFor();
      assert.deepEqual(calls[1].input, calls[0].input);
    },
  );

  for (const status of [403, 503]) {
    await scenario(
      `${status} failure preserves title, course and deadline`,
      async ({ page, calls, plans }) => {
        await page.setViewportSize({ width: 320, height: 568 });
        const title = "保存失败仍保留输入";
        await newEditor(page, title);
        plans.push({ status });
        await save(page).click();
        await expectRetained(page, title);
        assert.equal(
          await page.getByLabel("任务课程", { exact: true }).inputValue(),
          courseId,
        );
        assert.equal(
          await page.getByLabel("任务截止", { exact: true }).inputValue(),
          "2026-10-18",
        );
        assert.equal(calls.length, 1);
        assert.equal(
          (await editor(page).textContent()).includes("synthetic-failure"),
          false,
        );
        const alert = editor(page).locator(
          '.task-editor-footer [role="alert"]',
        );
        assert.equal(await alert.count(), 1);
        if (status === 503) {
          assert.match(await alert.innerText(), /结果尚未确认.*重试保存/);
          assert.doesNotMatch(await editor(page).innerText(), /保存未成功/);
          plans.push({});
          await save(page).click();
          await editor(page).waitFor({ state: "hidden" });
          assert.deepEqual(calls[1].input, calls[0].input);
        }
      },
    );
  }

  await scenario(
    "old user without injected transport remains read-only",
    async ({ page, calls }) => {
      await page.evaluate(() => window.controls.legacyUser());
      await page
        .getByText(
          "此账号的任务与已保存正文仅供查看。新增、编辑与完成暂未开放。",
          { exact: true },
        )
        .waitFor();
      for (const name of ["新增任务", "编辑", "完成", "归档"]) {
        const buttons = await page
          .getByRole("button", { name, exact: true })
          .all();
        assert.ok(buttons.length > 0, `${name} must be present`);
        for (const button of buttons)
          assert.equal(await button.isDisabled(), true);
      }
      assert.equal(calls.length, 0);
      assert.equal(await editor(page).count(), 0);
    },
  );

  for (const control of [
    "missingCsrf",
    "invalidCsrf",
    "missingPrincipal",
    "mismatchedOwner",
    "preview",
    "storageUnavailable",
  ]) {
    await scenario(
      `${control} cannot grant a task write`,
      async ({ page, calls }) => {
        await page.evaluate((control) => window.controls[control](), control);
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll("button")].find(
              (button) => button.textContent === "新增任务",
            )?.disabled,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "新增任务", exact: true })
            .isDisabled(),
          true,
        );
        for (const button of await page
          .getByRole("button", { name: "归档", exact: true })
          .all())
          assert.equal(await button.isDisabled(), true);
        assert.equal(calls.length, 0);
      },
    );
  }

  await scenario(
    "account and grant key changes clear the editor and never submit old input",
    async ({ page, calls, plans }) => {
      await newEditor(page, "账号 A 的未提交私人输入");
      await page.evaluate(() => window.controls.switchAccount());
      await page
        .locator(".task-center-title")
        .getByText("账号 B 的已有任务", { exact: true })
        .waitFor();
      assert.equal(await editor(page).count(), 0);
      assert.equal(calls.length, 0);
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).inputValue(),
        "",
      );
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("账号 B 的新任务");
      await page.getByLabel("截止类型", { exact: true }).selectOption("none");
      plans.push({});
      await save(page).click();
      await page
        .getByText("“账号 B 的新任务”已保存到网站。", { exact: true })
        .waitFor();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].csrf, csrfB);
      assert.equal(calls[0].input.patch.title, "账号 B 的新任务");
      assert.equal(JSON.stringify(calls).includes("未提交私人输入"), false);
      await newEditor(page, "撤权前未提交输入");
      await page.evaluate(() => window.controls.revoke());
      await page.waitForFunction(() => !document.querySelector(".task-editor"));
      assert.equal(
        await page
          .getByRole("button", { name: "新增任务", exact: true })
          .isDisabled(),
        true,
      );
      assert.equal(calls.length, 1);
    },
  );

  await scenario(
    "late old-account receipt never calls onChanged even when transport ignores abort",
    async ({ page, calls, plans, release }) => {
      await page.evaluate(() => {
        window.synthetic.ignoreAbort = true;
      });
      await newEditor(page, "账号 A 的晚到保存");
      plans.push({ delay: true });
      await save(page).click();
      await page.waitForFunction(
        () => document.querySelector(".task-editor fieldset")?.disabled,
      );
      assert.equal(calls.length, 1);
      await page.evaluate(() => window.controls.switchAccount());
      await page
        .locator(".task-center-title")
        .getByText("账号 B 的已有任务", { exact: true })
        .waitFor();
      assert.equal(await editor(page).count(), 0);
      await release(0);
      assert.deepEqual(await changed(page), []);
      assert.equal(
        (await page.locator("body").textContent()).includes(
          "账号 A 的晚到保存",
        ),
        false,
      );
      assert.equal(calls.length, 1);
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).inputValue(),
        "",
      );
    },
  );

  await scenario(
    "late receipt decoding after grant revocation never calls onChanged",
    async ({ page, calls, plans }) => {
      await page.evaluate(() => {
        window.synthetic.delayDecode = true;
      });
      await newEditor(page, "撤权后的晚到回执");
      plans.push({});
      await save(page).click();
      await page.waitForFunction(
        () => typeof window.synthetic.finishDecode === "function",
      );
      await page.evaluate(() => window.controls.revoke());
      await page.waitForFunction(() => !document.querySelector(".task-editor"));
      await page.evaluate(async () => {
        window.synthetic.finishDecode();
        await new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        );
      });
      assert.deepEqual(await changed(page), []);
      assert.equal(calls.length, 1);
      assert.equal(
        await page
          .getByRole("button", { name: "新增任务", exact: true })
          .isDisabled(),
        true,
      );
    },
  );

  assert.deepEqual(errors, []);
  assert.deepEqual(expectedHttpFailures.sort(), [403, 503]);
  assert.deepEqual(
    unexpectedNetwork,
    [],
    "no old API, external service or model call",
  );
  console.log(
    JSON.stringify(
      {
        passed: results.length,
        results,
        errors,
        expectedHttpFailures,
        unexpectedNetwork,
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
}
