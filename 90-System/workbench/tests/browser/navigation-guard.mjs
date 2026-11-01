// Exercise the actual navigation hook in Chromium with synthetic retained input.
// No Worker, accounts, external service, or production data is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../", import.meta.url)),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright"),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-navigation-guard-")),
  bundle = path.join(temporary, "app.js"),
  results = [],
  errors = [],
  outbound = [];
fs.chmodSync(temporary, 0o700);

// The synthetic editor stays mounted. Its guard records the transition contract;
// application-specific editor ownership is covered by the full app suites.
await build({
  stdin: {
    contents: `import React, {useCallback, useEffect, useRef, useState} from "react";
      import {createRoot} from "react-dom/client";
      import {useWorkbenchLocation} from "./hooks/use-workbench-location.ts";
      import {locationHref} from "./lib/workbench-state.mjs";
      import {LeavePromptCoordinator} from "./lib/leave-prompt.mjs";
      function App() {
        const [answer, setAnswer] = useState(""), [scoped, setScoped] = useState(false),
          input = useRef({answer, scoped, protectedInput:false}), calls = useRef([]), events = useRef([]),
          prompts = useRef(new LeavePromptCoordinator());
        input.current.answer = answer;
        input.current.scoped = scoped;
        const protect = useCallback((protectedInput) => {
          input.current.protectedInput = protectedInput;
          prompts.current.set("synthetic", protectedInput, [
            {id:"retained-answer", content:input.current.answer},
          ]);
        }, []);
        const guard = useCallback((transition) => {
          calls.current.push(transition || null);
          events.current.push({kind:"guard", transition:transition || null, index:history.state?.workbenchIndex});
          if (!input.current.protectedInput) return false;
          if (transition?.intent === "module-root" && input.current.scoped) return false;
          if (!transition || !input.current.scoped) return true;
          return transition.from.view === "tasks";
        }, []), confirmNavigation = useCallback(() => prompts.current.request({
          sources:["synthetic"],
          message:"当前有未保存的内容或正在处理的操作。继续离开吗？",
          confirm:message => window.confirm(message),
        }), []), present = useCallback(update => {
          if (window.holdLocationPresentation) window.resumeLocationPresentation = update;
          else update();
        }, []), nav = useWorkbenchLocation(guard, confirmNavigation, present);
        const go = patch => { window.lastNavigation = nav.navigate(patch); };
        useEffect(() => {
          const recheck = () => protect(input.current.protectedInput);
          const traversed = event => events.current.push({kind:"pop", index:event.state?.workbenchIndex, renderedIndex:history.state?.workbenchIndex});
          window.addEventListener("focus", recheck);
          window.addEventListener("popstate", traversed);
          return () => {
            window.removeEventListener("focus", recheck);
            window.removeEventListener("popstate", traversed);
          };
        }, [protect]);
        useEffect(() => {
          window.nav = {...nav, calls: calls.current, events:events.current, href: locationHref(nav.location)};
        }, [nav.location]);
        return <main>
          <label>Synthetic retained answer<input id="answer" value={answer} onChange={e => {
            input.current.answer = e.target.value;
            setAnswer(e.target.value);
            protect(Boolean(e.target.value));
          }}/></label>
          <label>Scoped editor policy<input id="scoped" type="checkbox" checked={scoped} onChange={e => setScoped(e.target.checked)}/></label>
          <pre id="state">{JSON.stringify(nav.location)}</pre>
          <button id="practice" onClick={() => go({view:"practice"})}>Practice</button>
          <button id="courses" onClick={() => go({view:"courses"})}>Courses</button>
          <button id="history" onClick={() => go({view:"history", hroute:""})}>History</button>
          <button id="tasks" onClick={() => go({view:"tasks", troute:""})}>Tasks</button>
          <button id="same" onClick={() => go({view:nav.location.view})}>Same page</button>
          <button id="root-practice" onClick={() => nav.navigateRoot("practice")}>Sidebar practice root</button>
          <button id="root-courses" onClick={() => nav.navigateRoot("courses")}>Sidebar courses root</button>
          <button id="inactive" onClick={() => go({hq:"synthetic retained filter", tshow:"all"})}>Inactive filters</button>
          <button id="save-cycle" onClick={() => {
            protect(false);
            queueMicrotask(() => protect(true));
          }}>Synthetic save state cycle</button>
          <button id="request-cycle" onClick={() => {
            window.syntheticRequestComplete = false;
            protect(true);
            void fetch("/synthetic-status").then(response => response.json()).then(() => {
              protect(false);
              protect(true);
              window.syntheticRequestComplete = true;
            });
          }}>Synthetic request state cycle</button>
        </main>;
      }
      createRoot(document.getElementById("root")).render(<App/>);`,
    sourcefile: "synthetic-navigation.tsx",
    loader: "tsx",
    resolveDir: app,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: bundle,
  alias: { "@": app },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const script = fs.readFileSync(bundle),
  server = http.createServer((request, response) => {
    if (request.url === "/app.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(script);
    } else if (request.url === "/synthetic-status") {
      response.setHeader("Content-Type", "application/json");
      response.end('{"synthetic":true}');
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"></head><body style="min-height:3000px"><div id="root"></div><script src="/app.js"></script></body></html>',
      );
    }
  });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      (process.platform === "darwin"
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : "/usr/bin/chromium"),
    args: ["--no-sandbox"],
  });

async function scenario(name, run) {
  if (
    process.env.NAVIGATION_SCENARIO_FILTER &&
    !name.includes(process.env.NAVIGATION_SCENARIO_FILTER)
  )
    return;
  const context = await browser.newContext(),
    page = await context.newPage(),
    dialogs = [];
  let accept = true;
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    outbound.push(route.request().url());
    return route.abort();
  });
  const snapshot = () =>
    page.evaluate(() => ({
      location: window.nav.location,
      href: location.pathname + location.search,
      renderedHref: window.nav.href,
      state: history.state,
      length: history.length,
      answer: document.querySelector("#answer").value,
      inputMounted: document.querySelector("#answer") === window.retainedInput,
    }));
  const settle = async () => {
    await page.waitForFunction(
      () =>
        location.pathname + location.search === window.nav.href &&
        JSON.stringify(history.state.workbenchLocation) ===
          JSON.stringify(window.nav.location),
    );
    // History traversals are queued browser tasks. Check again after their
    // events have drained, so a transient correct cursor cannot pass the test.
    await page.waitForTimeout(100);
    const settled = await snapshot();
    assert.equal(settled.href, settled.renderedHref);
    assert.deepEqual(settled.state.workbenchLocation, settled.location);
    return settled;
  };
  const click = async (id) => {
    await page.locator("#" + id).click();
    return settle();
  };
  try {
    await page.goto(origin);
    await page.waitForFunction(() => window.nav);
    await page.evaluate(() => {
      window.retainedInput = document.querySelector("#answer");
    });
    await run({
      page,
      click,
      snapshot,
      settle,
      dialogs,
      accept: (value) => {
        accept = value;
      },
    });
    results.push(name);
    console.log("PASS " + name);
  } finally {
    await context.close();
  }
}

try {
  for (const view of ["today", "tasks", "monitor"]) {
    await scenario(
      `review returns to exact ${view} source after reload`,
      async ({ page, settle }) => {
        const sid = "11111111-1111-4111-8111-111111111111";
        await page.evaluate(
          (view) =>
            window.nav.navigate({
              view,
              ...(view === "tasks"
                ? { troute: "site_22222222-2222-4222-8222-222222222222" }
                : {}),
              ...(view === "monitor" ? { course: "SYN" } : {}),
            }),
          view,
        );
        const source = (await settle()).location;
        await page.evaluate(
          (sid) =>
            window.nav.navigate(
              { view: "practice", mode: "recall", psid: sid },
              false,
              true,
              "review-start",
            ),
          sid,
        );
        await settle();
        await page.evaluate(
          (sid) => window.nav.navigate({ view: "report", rroute: sid }),
          sid,
        );
        await settle();
        await page.reload();
        await page.waitForFunction(
          () => window.nav?.location.view === "report",
        );
        await page.evaluate(() => window.nav.backToReviewSource());
        assert.deepEqual((await settle()).location, source);
      },
    );
  }
  await scenario(
    "followup return from deep link uses its original report",
    async ({ page, settle }) => {
      const sid = "11111111-1111-4111-8111-111111111111",
        aid = "22222222-2222-4222-8222-222222222222",
        drill = "33333333-3333-4333-8333-333333333333";
      await page.goto(`${origin}/practice/drill?pbsid=${sid}&pbaid=${aid}`);
      await page.waitForFunction(() => window.nav?.location.pbsid);
      await page.evaluate(
        ({ drill }) =>
          window.nav.navigate(
            { psid: drill, pbsid: "", pbaid: "" },
            true,
            false,
          ),
        { drill },
      );
      await settle();
      await page.evaluate(() => window.nav.backFromFollowup());
      const state = await settle();
      assert.equal(state.location.view, "report");
      assert.equal(state.location.rroute, sid);
      assert.equal(state.location.raid, aid);
      assert.equal(state.state.workbenchReportSource, undefined);
      await page.evaluate(() => window.nav.backFromReport());
      const parent = await settle();
      assert.equal(parent.location.view, "history");
    },
  );
  await scenario(
    "followup return restores report and retains protected input",
    async ({ page, settle, accept }) => {
      const sid = "11111111-1111-4111-8111-111111111111",
        aid = "22222222-2222-4222-8222-222222222222",
        drill = "33333333-3333-4333-8333-333333333333";
      await page.evaluate(
        ({ sid }) => window.nav.navigate({ view: "report", rroute: sid }),
        { sid },
      );
      await settle();
      await page.evaluate(
        ({ sid, aid }) =>
          window.nav.navigate({
            view: "practice",
            mode: "drill",
            pbsid: sid,
            pbaid: aid,
          }),
        { sid, aid },
      );
      await settle();
      await page.evaluate(
        ({ drill }) =>
          window.nav.navigate(
            { psid: drill, pbsid: "", pbaid: "" },
            true,
            false,
          ),
        { drill },
      );
      await settle();
      await page.locator("#answer").fill("retained synthetic answer");
      accept(false);
      await page.evaluate(() => window.nav.backFromFollowup());
      await page.waitForTimeout(400);
      assert.equal(
        (await page.evaluate(() => window.nav.location)).mode,
        "drill",
      );
      assert.equal(
        await page.locator("#answer").inputValue(),
        "retained synthetic answer",
      );
      accept(true);
      await page.evaluate(() => window.nav.backFromFollowup());
      await page.waitForFunction(() => window.nav.location.view === "report");
      await settle();
      assert.equal(
        (await page.evaluate(() => window.nav.location)).rroute,
        sid,
      );
      await page.goForward();
      await settle();
      assert.equal(
        (await page.evaluate(() => window.nav.location)).mode,
        "drill",
      );
    },
  );
  await scenario(
    "明确栏目根页不等待旧页面截取，普通链接仍保留呈现契约",
    async ({ page, settle }) => {
      await page.evaluate(() =>
        window.nav.navigate({
          view: "practice",
          psid: "11111111-1111-4111-8111-111111111111",
        }),
      );
      await settle();
      await page.evaluate(() => {
        window.holdLocationPresentation = true;
        document.querySelector("#root-courses").click();
      });
      await settle();
      assert.equal(
        (await page.evaluate(() => window.nav.location)).view,
        "courses",
      );
      assert.equal(new URL(page.url()).pathname, "/courses");
      await page.evaluate(() => window.nav.navigate({ view: "tasks" }));
      assert.equal(new URL(page.url()).pathname, "/tasks");
      assert.equal(
        (await page.evaluate(() => window.nav.location)).view,
        "courses",
      );
      await page.evaluate(() => {
        window.holdLocationPresentation = false;
        window.resumeLocationPresentation();
      });
      await settle();
      assert.equal(
        (await page.evaluate(() => window.nav.location)).view,
        "tasks",
      );
    },
  );
  await scenario(
    "明确点击栏目回根页且保留输入，后退前进恢复各自上下文",
    async ({ page, settle, dialogs }) => {
      const sid = "11111111-1111-4111-8111-111111111111",
        mid = "22222222-2222-4222-8222-222222222222";
      await page.evaluate(
        ({ sid, mid }) =>
          window.nav.navigate({
            view: "practice",
            mode: "recall",
            psid: sid,
            mid,
            course: "CALC",
            q: "old material",
            hq: "old record",
            troute: "old-task",
          }),
        { sid, mid },
      );
      await settle();
      await page.locator("#scoped").check();
      await page
        .locator("#answer")
        .fill("Retained draft while visiting a clean root");
      await page.evaluate(() => scrollTo(0, 700));
      await page.evaluate(() =>
        document.querySelector("#root-practice").click(),
      );
      await settle();
      let value = await page.evaluate(() => window.nav.location);
      assert.equal(value.view, "practice");
      assert.equal(value.psid, "");
      assert.equal(value.mid, "");
      assert.equal(value.course, "");
      assert.equal(value.hq, "");
      assert.equal(value.troute, "");
      assert.equal(new URL(page.url()).pathname, "/practice/recall");
      assert.equal(new URL(page.url()).search, "");
      assert.equal(
        await page.locator("#answer").inputValue(),
        "Retained draft while visiting a clean root",
      );
      assert.equal(dialogs.length, 0);
      await page.goBack();
      await settle();
      value = await page.evaluate(() => window.nav.location);
      assert.equal(value.psid, sid);
      assert.equal(value.mid, mid);
      assert.equal(await page.evaluate(() => scrollY), 700);
      await page.goForward();
      await settle();
      assert.equal((await page.evaluate(() => window.nav.location)).psid, "");
      await page.evaluate(() => scrollTo(0, 600));
      await page.evaluate(() =>
        document.querySelector("#root-practice").click(),
      );
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 0);
      await page.evaluate(() =>
        window.nav.navigate({
          view: "courses",
          course: "CALC",
          mid: "22222222-2222-4222-8222-222222222222",
          q: "old material",
        }),
      );
      await settle();
      await page.evaluate(() =>
        document.querySelector("#root-courses").click(),
      );
      await settle();
      value = await page.evaluate(() => window.nav.location);
      assert.equal(value.course, "");
      assert.equal(value.mid, "");
      assert.equal(value.q, "");
      assert.equal(new URL(page.url()).pathname, "/courses");
      assert.equal(new URL(page.url()).search, "");
      assert.equal(
        await page.locator("#answer").inputValue(),
        "Retained draft while visiting a clean root",
      );
    },
  );
  await scenario(
    "当前长页直接刷新后保留当前位置和筛选",
    async ({ page, settle }) => {
      await page.evaluate(() =>
        window.nav.navigate({
          view: "courses",
          course: "CALC",
          q: "synthetic retained search",
          page: 3,
        }),
      );
      await settle();
      await page.evaluate(() => scrollTo(0, 700));
      assert.equal(await page.evaluate(() => scrollY), 700);
      await page.reload();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 700);
      assert.equal(
        await page.evaluate(() => window.nav.location.q),
        "synthetic retained search",
      );
      assert.equal(await page.evaluate(() => window.nav.location.page), 3);
    },
  );
  await scenario(
    "资源切换从当前任务顶部开始，筛选保留位置",
    async ({ page, settle }) => {
      await page.evaluate(() =>
        window.nav.navigate({ view: "courses", course: "CALC" }),
      );
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 700);
        window.nav.navigate({ course: "ECON" });
      });
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 0);
      await page.evaluate(() => {
        scrollTo(0, 450);
        window.nav.navigate({ q: "synthetic filter" });
      });
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 450);
      await page.evaluate(() =>
        window.nav.navigate({
          view: "practice",
          mode: "recall",
          mid: "11111111-1111-4111-8111-111111111111",
        }),
      );
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 800);
        window.nav.navigate({ mid: "22222222-2222-4222-8222-222222222222" });
      });
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 0);
      await page.evaluate(() => {
        scrollTo(0, 600);
        window.nav.navigate({ mode: "drill" });
      });
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 0);
    },
  );
  await scenario(
    "前进恢复最后离开位置，重复URL各自保留滚动",
    async ({ page, settle }) => {
      await page.evaluate(() =>
        window.nav.navigate({ view: "courses", course: "CALC" }),
      );
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 350);
        window.nav.navigate({ view: "processing" });
      });
      await settle();
      await page.evaluate(() => scrollTo(0, 800));
      await page.goBack();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 350);
      await page.goForward();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 800);
      await page.evaluate(() => window.nav.navigate({ view: "courses" }));
      await settle();
      await page.evaluate(() => scrollTo(0, 550));
      await page.goBack();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 800);
      await page.goBack();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 350);
      await page.goForward();
      await settle();
      await page.goForward();
      await settle();
      assert.equal(await page.evaluate(() => scrollY), 550);
    },
  );
  await scenario(
    "相同页面点击和相同状态 popstate 不确认、不增加历史",
    async ({ page, click, snapshot, settle, dialogs }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot(),
        calls = await page.evaluate(() => window.nav.calls.length);
      await click("same");
      await page.evaluate(() =>
        dispatchEvent(new PopStateEvent("popstate", { state: history.state })),
      );
      assert.deepEqual(await settle(), before);
      assert.equal(await page.evaluate(() => window.nav.calls.length), calls);
      assert.deepEqual(dialogs, []);
    },
  );
  await scenario(
    "非当前模块筛选更新保留完整状态并替换当前历史",
    async ({ page, click, snapshot, settle, dialogs }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      const changed = await click("inactive");
      assert.equal(changed.href, before.href);
      assert.equal(changed.length, before.length);
      assert.equal(changed.state.workbenchIndex, before.state.workbenchIndex);
      assert.equal(changed.location.hq, "synthetic retained filter");
      assert.equal(changed.location.tshow, "all");
      // A real duplicate entry with only inactive state changed must restore its
      // full state when traversed, while its effective practice URL stays equal.
      await page.evaluate(() => {
        history.pushState(
          {
            ...history.state,
            workbenchIndex: history.state.workbenchIndex + 1,
            workbenchLocation: {
              ...history.state.workbenchLocation,
              hq: "another synthetic filter",
            },
          },
          "",
          location.href,
        );
        dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      });
      await settle();
      assert.equal((await snapshot()).location.hq, "another synthetic filter");
      await page.evaluate(() => history.back());
      const restored = await settle();
      assert.equal(restored.location.hq, "synthetic retained filter");
      assert.equal(restored.state.workbenchIndex, before.state.workbenchIndex);
      assert.equal(restored.answer, "synthetic retained answer");
      assert.deepEqual(dialogs, []);
    },
  );
  await scenario(
    "真实重复历史条目返回不弹出离开确认",
    async ({ page, click, snapshot, settle, dialogs }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      await page.evaluate(() => {
        history.pushState(history.state, "", location.href);
        history.back();
      });
      const after = await settle();
      assert.equal(after.href, before.href);
      assert.equal(after.state.workbenchIndex, before.state.workbenchIndex);
      assert.deepEqual(after.location, before.location);
      assert.deepEqual(dialogs, []);
    },
  );
  await scenario(
    "首次点击取消保留输入，同内容再次安全导航直接通过且只提示一次",
    async ({ page, click, snapshot, dialogs, accept }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await click("courses");
      const rejected = await snapshot();
      assert.equal(rejected.state.workbenchScrollRestoreCancelled, true);
      assert.deepEqual(
        {
          ...rejected,
          state: {
            ...rejected.state,
            workbenchScrollRestoreCancelled:
              before.state.workbenchScrollRestoreCancelled,
          },
        },
        before,
      );
      assert.equal(await page.evaluate(() => window.lastNavigation), false);
      assert.equal(dialogs.length, 1);
      const after = await click("courses");
      assert.equal(await page.evaluate(() => window.lastNavigation), true);
      assert.equal(dialogs.length, 1);
      assert.equal(dialogs[0].type, "confirm");
      assert.equal(
        dialogs[0].message,
        "当前有未保存的内容或正在处理的操作。继续离开吗？",
      );
      assert.equal(after.location.view, "courses");
      assert.equal(after.state.workbenchIndex, before.state.workbenchIndex + 1);
      assert.equal(after.length, before.length + 1);
      assert.equal(after.answer, before.answer);
      assert.equal(after.inputMounted, true);
    },
  );
  await scenario(
    "保存状态、请求和焦点重查不重置提示，只有答案变更重新提示且刷新仍受保护",
    async ({ page, click, snapshot, dialogs, accept }) => {
      await click("practice");
      const original = "synthetic retained answer";
      await page.locator("#answer").fill(original);
      const before = await snapshot();
      accept(false);
      await click("courses");
      assert.equal(await page.evaluate(() => window.lastNavigation), false);
      const rejected = await snapshot();
      assert.equal(rejected.state.workbenchScrollRestoreCancelled, true);
      assert.deepEqual(
        {
          ...rejected,
          state: {
            ...rejected.state,
            workbenchScrollRestoreCancelled:
              before.state.workbenchScrollRestoreCancelled,
          },
        },
        before,
      );
      assert.equal(dialogs.length, 1);
      await click("save-cycle");
      await click("request-cycle");
      await page.waitForFunction(
        () => window.syntheticRequestComplete === true,
      );
      await page.locator("#answer").focus();
      await page.locator("#same").focus();
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      await click("same");
      assert.deepEqual(await snapshot(), rejected);
      const after = await click("courses");
      assert.equal(await page.evaluate(() => window.lastNavigation), true);
      assert.equal(after.location.view, "courses");
      assert.equal(after.answer, original);
      assert.equal(after.inputMounted, true);
      assert.equal(dialogs.length, 1);
      const documentProtected = () =>
        page.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true });
          dispatchEvent(event);
          return event.defaultPrevented;
        });
      assert.equal(await documentProtected(), true);
      await page.locator("#answer").fill("synthetic changed answer");
      const changed = await snapshot();
      await click("tasks");
      assert.equal(await page.evaluate(() => window.lastNavigation), false);
      const changedRejected = await snapshot();
      assert.equal(changedRejected.state.workbenchScrollRestoreCancelled, true);
      assert.deepEqual(
        {
          ...changedRejected,
          state: {
            ...changedRejected.state,
            workbenchScrollRestoreCancelled:
              changed.state.workbenchScrollRestoreCancelled,
          },
        },
        changed,
      );
      assert.equal(dialogs.length, 2);
      const continued = await click("tasks");
      assert.equal(await page.evaluate(() => window.lastNavigation), true);
      assert.equal(continued.location.view, "tasks");
      assert.equal(continued.answer, changed.answer);
      assert.equal(continued.inputMounted, true);
      assert.equal(dialogs.length, 2);
      assert.equal(await documentProtected(), true);
      // Returning to an older string is still a new edit revision.
      await page.locator("#answer").fill(original);
      const reverted = await snapshot();
      await click("history");
      assert.equal(await page.evaluate(() => window.lastNavigation), false);
      const revertedRejected = await snapshot();
      assert.equal(
        revertedRejected.state.workbenchScrollRestoreCancelled,
        true,
      );
      assert.deepEqual(
        {
          ...revertedRejected,
          state: {
            ...revertedRejected.state,
            workbenchScrollRestoreCancelled:
              reverted.state.workbenchScrollRestoreCancelled,
          },
        },
        reverted,
      );
      assert.equal(dialogs.length, 3);
    },
  );
  await scenario(
    "浏览器首次返回取消恢复 URL/UI/索引，同内容再次返回直接通过",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await page.evaluate(() => history.back());
      assert.deepEqual(await settle(), before);
      assert.equal(dialogs.length, 1);
      await page.evaluate(() => history.back());
      const after = await settle();
      assert.equal(after.location.view, "today");
      assert.equal(after.state.workbenchIndex, 0);
      assert.equal(after.length, before.length);
      assert.equal(after.answer, before.answer);
      assert.equal(after.inputMounted, true);
      assert.equal(dialogs.length, 1);
    },
  );
  await scenario(
    "每次答案变更后的连续两次返回取消均恢复 URL/UI/索引且不插入历史",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("courses");
      await click("practice");
      accept(false);
      for (let attempt = 0; attempt < 4; attempt++) {
        await page
          .locator("#answer")
          .fill("synthetic retained answer revision " + attempt);
        const before = await snapshot();
        await page.evaluate(() => {
          history.back();
          history.back();
        });
        assert.deepEqual(await settle(), before);
        assert.equal(dialogs.length, attempt + 1);
      }
      assert.equal(dialogs.length, 4);
    },
  );
  await scenario(
    "取消复位期间点击及来源返回均不创建重复导航",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("courses");
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await page.evaluate(() => {
        addEventListener(
          "popstate",
          () => {
            window.pendingNavigation = [
              window.nav.navigate({ view: "history" }),
              window.nav.backToHistory(),
              window.nav.backToTaskSource(),
            ];
          },
          { once: true },
        );
        history.back();
        history.back();
      });
      assert.deepEqual(await settle(), before);
      assert.deepEqual(await page.evaluate(() => window.pendingNavigation), [
        false,
        false,
        false,
      ]);
      assert.equal(dialogs.length, 1);
    },
  );
  await scenario(
    "连续返回与前进取消恢复到原条目",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("courses");
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await page.evaluate(() => {
        history.back();
        history.back();
        history.forward();
      });
      assert.deepEqual(await settle(), before);
      assert.equal(dialogs.length, 1);
    },
  );
  for (const direction of ["back", "forward"]) {
    await scenario(
      `复位请求已发出时再次 ${direction} 恢复完成后安全续走且只提示一次`,
      async ({ page, click, snapshot, settle, dialogs, accept }) => {
        await click("courses");
        await click("history");
        await click("practice");
        await click("history");
        await page.evaluate(() => history.back());
        await settle();
        await page.locator("#answer").fill("synthetic retained answer");
        const before = await snapshot();
        accept(false);
        await page.evaluate((direction) => {
          const nativeGo = history.go.bind(history),
            extra = history[direction].bind(history);
          let injected = false;
          window.recoveryTraversals = 0;
          window.nav.calls.length = 0;
          window.nav.events.length = 0;
          history.go = (delta) => {
            const queuedIndex = history.state.workbenchIndex + delta;
            window.recoveryTraversals++;
            window.nav.events.push({
              kind: "recovery-request",
              delta,
              index: history.state.workbenchIndex,
            });
            nativeGo(delta);
            if (!injected) {
              injected = true;
              queueMicrotask(() => {
                window.nav.events.push({
                  kind: "extra-request",
                  direction,
                  index: history.state.workbenchIndex,
                  queuedIndex,
                });
                extra();
              });
            }
          };
          history.back();
        }, direction);
        const after = await settle(),
          events = await page.evaluate(() => window.nav.events),
          corrections = events.filter(
            (event) => event.kind === "recovery-request",
          ),
          guards = events.filter((event) => event.kind === "guard");
        assert.ok(await page.evaluate(() => window.recoveryTraversals > 0));
        assert.equal(dialogs.length, 1);
        assert.equal(after.answer, before.answer);
        assert.equal(after.inputMounted, true);
        assert.equal(after.length, before.length);
        for (const correction of corrections)
          assert.equal(
            correction.delta,
            before.state.workbenchIndex - correction.index,
          );
        const restoredAt = events.findIndex(
          (event) =>
            event.kind === "pop" && event.index === before.state.workbenchIndex,
        );
        assert.ok(
          restoredAt >= 0,
          "Recovery must reach the cancelled source entry",
        );
        assert.deepEqual(guards[0].transition.from, before.location);
        if (after.state.workbenchIndex === before.state.workbenchIndex) {
          assert.deepEqual(after, before);
          assert.equal(guards.length, 1);
        } else {
          // An extra traversal after recovery is a new safe departure. Its
          // guard must run only after the original entry has been restored.
          assert.equal(guards.length, 2);
          const extra = events.find((event) => event.kind === "extra-request");
          const step = direction === "back" ? -1 : 1;
          // Chromium can resolve the extra traversal from the already queued
          // correction target before history.state reflects that native cursor.
          assert.ok(
            [extra.index + step, extra.queuedIndex + step].includes(
              after.state.workbenchIndex,
            ),
          );
          const departedAt = events.indexOf(guards[1]);
          assert.ok(departedAt > restoredAt);
          assert.deepEqual(guards[1].transition.from, before.location);
          assert.deepEqual(guards[1].transition.to, after.location);
          assert.equal(guards[1].index, after.state.workbenchIndex);
          assert.equal(events[departedAt + 1].kind, "pop");
          assert.equal(
            events[departedAt + 1].index,
            after.state.workbenchIndex,
          );
        }
      },
    );
  }
  await scenario(
    "transition 提供准确来源与目标，保留输入仍保护实际刷新",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      await page.locator("#scoped").check();
      await page.evaluate(() => {
        window.nav.calls.length = 0;
      });
      await click("courses");
      await click("history");
      await page.evaluate(() => history.back());
      await settle();
      await click("practice");
      assert.equal(dialogs.length, 0);
      assert.deepEqual(
        await page.evaluate(() =>
          window.nav.calls.map((value) => [value.from.view, value.to.view]),
        ),
        [
          ["practice", "courses"],
          ["courses", "history"],
          ["history", "courses"],
          ["courses", "practice"],
        ],
      );
      await click("courses");
      const before = await snapshot();
      accept(false);
      await assert.rejects(
        page.reload({ timeout: 800 }),
        /ERR_ABORTED|Timeout 800ms exceeded/,
      );
      assert.deepEqual(await settle(), before);
      assert.equal(dialogs.length, 1);
      assert.equal(dialogs[0].type, "beforeunload");
      assert.equal(await page.evaluate(() => window.nav.calls.at(-1)), null);
    },
  );
  await scenario(
    "任务及历史详情返回保留筛选、滚动和任务焦点来源",
    async ({ page, settle, snapshot, dialogs }) => {
      await page.evaluate(() =>
        window.nav.navigate({
          view: "tasks",
          tshow: "all",
          tpage: 2,
          tq: "synthetic filter",
        }),
      );
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 400);
        window.nav.navigate({ view: "tasks", troute: "synthetic-task" });
      });
      let detail = await settle();
      assert.equal(detail.state.workbenchTaskSource.scrollY, 400);
      assert.equal(detail.state.workbenchTaskSource.focusId, "synthetic-task");
      await page.evaluate(() => window.nav.backToTaskSource());
      let source = await settle();
      assert.equal(source.location.troute, "");
      assert.equal(source.location.tpage, 2);
      assert.equal(source.location.tq, "synthetic filter");
      assert.equal(source.state.workbenchScrollY, 400);
      assert.equal(source.state.workbenchTaskFocusId, "synthetic-task");
      await page.evaluate(() =>
        window.nav.navigate({
          view: "history",
          hpage: 3,
          hq: "synthetic history",
        }),
      );
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 700);
        window.nav.navigate({ view: "history", hroute: "CALC" });
      });
      detail = await settle();
      assert.equal(detail.state.workbenchHistorySource.scrollY, 700);
      await page.evaluate(() => window.nav.backToHistory());
      source = await settle();
      assert.equal(source.location.hroute, "");
      assert.equal(source.location.hpage, 3);
      assert.equal(source.location.hq, "synthetic history");
      assert.equal(source.state.workbenchScrollY, 700);
      assert.deepEqual(
        (await snapshot()).state.workbenchLocation,
        source.location,
      );
      assert.deepEqual(dialogs, []);
    },
  );
  await scenario(
    "侧栏往返恢复各页滚动位置和筛选，Back 也恢复",
    async ({ page, settle }) => {
      await page.evaluate(() => window.nav.navigate({ view: "processing" }));
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 610);
        window.nav.navigate({ view: "courses", course: "ECON" });
      });
      await settle();
      await page.evaluate(() => {
        scrollTo(0, 350);
        window.nav.navigate({ view: "processing" });
      });
      await settle();
      await page.waitForFunction(() => Math.abs(scrollY - 610) < 2);
      await page.evaluate(() => window.nav.navigate({ view: "courses" }));
      await settle();
      await page.waitForFunction(() => Math.abs(scrollY - 350) < 2);
      await page.goBack();
      await settle();
      await page.waitForFunction(() => Math.abs(scrollY - 610) < 2);
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(outbound, []);
  console.log(
    JSON.stringify({
      passed: results.length,
      pageErrors: errors.length,
      outbound: outbound.length,
      isolated: true,
      sourceHook: true,
      sourceCoordinator: true,
    }),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
}
