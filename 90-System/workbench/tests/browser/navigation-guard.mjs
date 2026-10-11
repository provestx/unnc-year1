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
      function App() {
        const [answer, setAnswer] = useState(""), [scoped, setScoped] = useState(false),
          input = useRef({answer, scoped}), calls = useRef([]);
        input.current = {answer, scoped};
        const guard = useCallback((transition) => {
          calls.current.push(transition || null);
          if (!input.current.answer) return false;
          if (!transition || !input.current.scoped) return true;
          return transition.from.view === "tasks";
        }, []), nav = useWorkbenchLocation(guard);
        useEffect(() => {
          window.nav = {...nav, calls: calls.current, href: locationHref(nav.location)};
        }, [nav.location]);
        return <main>
          <label>Synthetic retained answer<input id="answer" value={answer} onChange={e => setAnswer(e.target.value)}/></label>
          <label>Scoped editor policy<input id="scoped" type="checkbox" checked={scoped} onChange={e => setScoped(e.target.checked)}/></label>
          <pre id="state">{JSON.stringify(nav.location)}</pre>
          <button id="practice" onClick={() => nav.navigate({view:"practice"})}>Practice</button>
          <button id="courses" onClick={() => nav.navigate({view:"courses"})}>Courses</button>
          <button id="history" onClick={() => nav.navigate({view:"history", hroute:""})}>History</button>
          <button id="tasks" onClick={() => nav.navigate({view:"tasks", troute:""})}>Tasks</button>
          <button id="same" onClick={() => nav.navigate({view:nav.location.view})}>Same page</button>
          <button id="inactive" onClick={() => nav.navigate({hq:"synthetic retained filter", tshow:"all"})}>Inactive filters</button>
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
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });

async function scenario(name, run) {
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
    "点击取消保留输入，随后确认只执行一次导航",
    async ({ page, click, snapshot, dialogs, accept }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await click("courses");
      assert.deepEqual(await snapshot(), before);
      assert.equal(dialogs.length, 1);
      accept(true);
      const after = await click("courses");
      assert.equal(dialogs.length, 2);
      assert.equal(after.location.view, "courses");
      assert.equal(after.state.workbenchIndex, before.state.workbenchIndex + 1);
      assert.equal(after.length, before.length + 1);
      assert.equal(after.answer, before.answer);
    },
  );
  await scenario(
    "浏览器返回取消恢复 URL/UI/索引，再次确认只发生一次",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      await page.evaluate(() => history.back());
      assert.deepEqual(await settle(), before);
      assert.equal(dialogs.length, 1);
      accept(true);
      await page.evaluate(() => history.back());
      const after = await settle();
      assert.equal(after.location.view, "today");
      assert.equal(after.state.workbenchIndex, 0);
      assert.equal(after.length, before.length);
      assert.equal(after.answer, before.answer);
      assert.equal(dialogs.length, 2);
    },
  );
  await scenario(
    "连续两次返回取消后最终 URL/UI/索引一致且不插入历史",
    async ({ page, click, snapshot, settle, dialogs, accept }) => {
      await click("courses");
      await click("practice");
      await page.locator("#answer").fill("synthetic retained answer");
      const before = await snapshot();
      accept(false);
      for (let attempt = 0; attempt < 4; attempt++) {
        await page.evaluate(() => {
          history.back();
          history.back();
        });
        assert.deepEqual(await settle(), before);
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
      `复位请求已发出时再次 ${direction} 最终恢复一致`,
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
          history.go = (delta) => {
            window.recoveryTraversals++;
            nativeGo(delta);
            if (!injected) {
              injected = true;
              queueMicrotask(extra);
            }
          };
          history.back();
        }, direction);
        assert.deepEqual(await settle(), before);
        assert.ok(await page.evaluate(() => window.recoveryTraversals > 0));
        // Forward can reach an existing later entry after the first restoration
        // finishes, which is a new departure and may require a second decision.
        assert.ok(dialogs.length >= 1 && dialogs.length <= 2);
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
  assert.deepEqual(errors, []);
  assert.deepEqual(outbound, []);
  console.log(
    JSON.stringify({
      passed: results.length,
      pageErrors: errors.length,
      outbound: outbound.length,
      isolated: true,
      sourceHook: true,
    }),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
}
