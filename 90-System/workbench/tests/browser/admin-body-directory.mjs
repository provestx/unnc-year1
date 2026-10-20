// Real connected React component and application CSS, with loopback synthetic
// metadata/body replies. No production accounts, bodies, models or mutations.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temporary = fs.mkdtempSync(
  path.join(os.tmpdir(), "admin-body-directory-"),
);
const built = path.resolve(
  process.env.ADMIN_BUILT_ASSET_DIR ?? path.join(app, "dist/client"),
);
const cssDirectory = path.join(built, "_next/static/css");
const cssFiles = fs
  .readdirSync(cssDirectory)
  .filter((name) => name.endsWith(".css"));
assert.ok(
  cssFiles.length,
  "Build application CSS before running this regression",
);
const compiledCss = cssFiles
  .map((name) => fs.readFileSync(path.join(cssDirectory, name), "utf8"))
  .join("\n");
const version = "unnc-stage2-v1";
const accountId = "22222222-2222-4222-8222-222222222222";
const resourceId = "33333333-3333-4333-8333-333333333333";
const target = { accountId, username: "SyntheticStudent" };
const original = {
  kind: "material_original",
  resourceId,
  page: null,
  label: "Lecture 1.pdf",
};
const clean = {
  kind: "material_clean_page",
  resourceId: "44444444-4444-4444-8444-444444444444",
  page: 2,
  label: "Lecture 2.pdf",
};

await build({
  stdin: {
    contents: `import {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConnectedAdminBodyView} from './app/admin/connected-body-view.tsx';
      import './app/account/status-view.css';
      function Harness() {
        const [revision,setRevision]=useState(0);
        const [enabled,setEnabled]=useState(true);
        const [accessKey,setAccessKey]=useState('synthetic-owner:grant-1');
        window.controls={refresh:()=>setRevision(v=>v+1),setEnabled,setAccessKey};
        return <main data-refresh={revision}><details open className='account-management'>
          <summary>平台管理</summary><ConnectedAdminBodyView enabled={enabled}
            accessKey={accessKey} csrfToken='synthetic-csrf'/>
        </details></main>;
      }
      createRoot(document.getElementById('root')).render(<Harness/>);`,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temporary, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((request, response) => {
  response.setHeader("Cache-Control", "no-store");
  if (request.url === "/harness.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(fs.readFileSync(path.join(temporary, "harness.js")));
  } else if (request.url === "/harness.css") {
    response.setHeader("Content-Type", "text/css");
    response.end(
      compiledCss +
        "\n" +
        fs.readFileSync(path.join(temporary, "harness.css"), "utf8"),
    );
  } else if (request.url === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  } else response.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
});

async function open(t, width = 1100) {
  const context = await browser.newContext({
    viewport: { width, height: 1100 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const calls = [],
    errors = [],
    outbound = [];
  const state = {
    target,
    resources: [original, clean],
    nextCursor: null,
    status: 200,
    hold: null,
    holdPath: null,
  };
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      outbound.push(request.url());
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    calls.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      method: request.method(),
      headers: request.headers(),
      body: request.postDataJSON(),
    });
    let reply;
    if (url.pathname.endsWith("/body-target"))
      reply = { contractVersion: version, target: state.target };
    else if (url.pathname.endsWith("/body-resources"))
      reply = {
        contractVersion: version,
        resources: state.resources,
        nextCursor: state.nextCursor,
      };
    else {
      assert.ok(url.pathname.endsWith("/body"));
      reply = "synthetic audited body";
    }
    const status = state.status;
    if (state.hold && url.pathname.endsWith(state.holdPath)) await state.hold;
    await route.fulfill({
      status,
      contentType:
        typeof reply === "string" ? "text/plain" : "application/json",
      body: typeof reply === "string" ? reply : JSON.stringify(reply),
    });
  });
  t.after(async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(outbound, []);
    assert.equal(
      await page.evaluate(() => localStorage.length + sessionStorage.length),
      0,
    );
    await context.close();
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "管理正文读取" }).waitFor();
  return { page, calls, state };
}
const username = (page) =>
  page.getByLabel("完整用户名（正文读取）", { exact: true });
const kind = (page) => page.getByLabel("正文类型", { exact: true });
const resource = (page) => page.getByLabel("可读取资源", { exact: true });
const purpose = (page) => page.getByLabel("读取用途", { exact: true });
const checkbox = (page) => page.getByRole("checkbox");
const submit = (page) => page.getByRole("button", { name: "确认并读取一次" });
const bodyCalls = (calls) =>
  calls.filter((call) => call.path.endsWith("/body"));
async function lookup(page) {
  await username(page).fill(target.username);
  await page.getByRole("button", { name: "查询用户与资源" }).click();
  await page
    .getByText("资源目录已核对。请选择正文类型和具体资源。", { exact: true })
    .waitFor();
}
async function select(page, value = original) {
  await kind(page).selectOption(value.kind);
  await resource(page).selectOption(
    JSON.stringify([value.kind, value.resourceId, value.page]),
  );
  await purpose(page).selectOption("support");
}
async function drain(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}
function hold(state, path) {
  let release;
  state.holdPath = path;
  state.hold = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    release();
    state.hold = null;
  };
}

test("query → native selectors → label/keyboard confirmation → audited owner-bound read", async (t) => {
  for (const width of [1100, 390])
    await t.test(`${width}px`, async (t) => {
      const { page, calls } = await open(t, width);
      assert.equal(await page.getByLabel("资源 ID（UUID）").count(), 0);
      assert.equal(await kind(page).isDisabled(), true);
      assert.equal(await checkbox(page).isDisabled(), true);
      assert.equal(calls.length, 0);
      await lookup(page);
      assert.equal(bodyCalls(calls).length, 0);
      await kind(page).click();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      assert.equal(await kind(page).inputValue(), original.kind);
      await resource(page).click();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await purpose(page).selectOption("support");
      assert.equal(await checkbox(page).isEnabled(), true);
      const box = await checkbox(page).evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        appearance: getComputedStyle(element).appearance,
      }));
      assert.equal(box.width, 20);
      assert.notEqual(box.appearance, "none");
      await page
        .getByText("我已确认目标与用途，同意记录此次读取", { exact: true })
        .click();
      assert.equal(await checkbox(page).isChecked(), true);
      await checkbox(page).focus();
      await page.keyboard.press("Space");
      assert.equal(await checkbox(page).isChecked(), false);
      await page.keyboard.press("Space");
      await page.evaluate(() => window.controls.refresh());
      await drain(page);
      assert.equal(await checkbox(page).isChecked(), true);
      assert.equal(await kind(page).inputValue(), original.kind);
      if (process.env.ADMIN_UI_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.ADMIN_UI_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(
            process.env.ADMIN_UI_EVIDENCE_DIR,
            `body-directory-${width}.png`,
          ),
          fullPage: true,
        });
      }
      await submit(page).click();
      await page.getByText("synthetic audited body", { exact: true }).waitFor();
      assert.equal(bodyCalls(calls).length, 1);
      assert.deepEqual(bodyCalls(calls)[0].body, {
        contractVersion: version,
        kind: original.kind,
        resourceId,
        page: null,
        purpose: "support",
        expectedOwnerId: accountId,
      });
      assert.equal(
        bodyCalls(calls)[0].headers["x-workbench-csrf"],
        "synthetic-csrf",
      );
      assert.equal(await checkbox(page).isChecked(), false);
      assert.equal(await submit(page).isDisabled(), true);
      assert.ok(
        await username(page).evaluate(
          (element) => element.getBoundingClientRect().height >= 44,
        ),
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    });
});

test("changing user invalidates confirmation/body and discards delayed body response", async (t) => {
  const { page, calls, state } = await open(t);
  await lookup(page);
  await select(page);
  const release = hold(state, "/body");
  await checkbox(page).check();
  await submit(page).click();
  await page.waitForFunction(
    () => document.querySelector('button[type="submit"]') !== null,
  );
  await username(page).fill("OtherStudent");
  release();
  await drain(page);
  assert.equal(await page.locator(".admin-body-result").count(), 0);
  assert.equal(await checkbox(page).isDisabled(), true);
  assert.equal(await kind(page).inputValue(), "");
  assert.equal(bodyCalls(calls).length, 1);
});

test("editing username rejects delayed old lookup and performs no body read", async (t) => {
  const { page, calls, state } = await open(t);
  const release = hold(state, "/body-target");
  await username(page).fill(target.username);
  await page.getByRole("button", { name: "查询用户与资源" }).click();
  await username(page).fill("OtherStudent");
  release();
  await drain(page);
  assert.equal(await page.locator(".admin-body-target").count(), 0);
  assert.equal(await kind(page).isDisabled(), true);
  assert.equal(
    calls.filter((call) => call.path.endsWith("body-resources")).length,
    0,
  );
  assert.equal(bodyCalls(calls).length, 0);
});

test("grant removal rejects delayed metadata and restored scope starts empty", async (t) => {
  const { page, state } = await open(t);
  const release = hold(state, "/body-resources");
  await username(page).fill(target.username);
  await page.getByRole("button", { name: "查询用户与资源" }).click();
  await page.locator(".admin-body-target").waitFor();
  await page.evaluate(() => window.controls.setEnabled(false));
  release();
  await drain(page);
  assert.equal(await page.locator(".admin-body-target").count(), 0);
  assert.equal(await checkbox(page).isDisabled(), true);
  await page.evaluate(() => window.controls.setEnabled(true));
  await drain(page);
  assert.equal(await username(page).inputValue(), "");
});

test("clean page is selected by label and resource pagination remains bound to user", async (t) => {
  const { page, calls, state } = await open(t);
  state.resources = [original];
  state.nextCursor = "synthetic-cursor";
  await lookup(page);
  state.resources = [clean];
  state.nextCursor = null;
  await page.getByRole("button", { name: "加载更多资源" }).click();
  await kind(page).waitFor({ state: "visible" });
  await page.waitForFunction(() =>
    [...document.querySelectorAll("select option")].some(
      (option) => option.value === "material_clean_page",
    ),
  );
  await select(page, clean);
  assert.match(await resource(page).textContent(), /Lecture 2.pdf · 第 2 页/);
  assert.equal(await page.getByLabel("页码（1–2000）").count(), 0);
  await checkbox(page).check();
  await submit(page).click();
  await page.getByText("synthetic audited body", { exact: true }).waitFor();
  assert.deepEqual(
    calls.filter((call) => call.path.endsWith("body-resources"))[1].query,
    { accountId, cursor: "synthetic-cursor" },
  );
  assert.equal(bodyCalls(calls)[0].body.page, 2);
});

test("empty and failed directory queries explain disabled confirmation and allow retry", async (t) => {
  const { page, calls, state } = await open(t);
  state.resources = [];
  await username(page).fill(target.username);
  await page.getByRole("button", { name: "查询用户与资源" }).click();
  await page.getByText(/该账号暂无当前读取接口支持的可读资料/).waitFor();
  assert.equal(await checkbox(page).isDisabled(), true);
  state.status = 503;
  await page.getByRole("button", { name: "重新核对资源" }).click();
  await page
    .getByText("资源查询未完成，可以重试；正文未读取。", { exact: true })
    .waitFor();
  state.status = 200;
  state.resources = [original];
  await page.getByRole("button", { name: "重新核对资源" }).click();
  await page
    .getByText("资源目录已核对。请选择正文类型和具体资源。", { exact: true })
    .waitFor();
  await select(page);
  assert.equal(await checkbox(page).isEnabled(), true);
  assert.equal(bodyCalls(calls).length, 0);
});

test("existing native practice is selectable and permission revision changes clear its confirmation", async (t) => {
  const { page, calls, state } = await open(t);
  const practice = {
    kind: "practice_body",
    resourceId,
    page: null,
    label: "练习 · 2026-10-20",
  };
  state.resources = [practice];
  await lookup(page);
  await select(page, practice);
  await checkbox(page).check();
  await page.evaluate(() =>
    window.controls.setAccessKey("synthetic-owner:grant-2"),
  );
  await drain(page);
  assert.equal(await username(page).inputValue(), "");
  assert.equal(await checkbox(page).isDisabled(), true);
  assert.equal(bodyCalls(calls).length, 0);
  await lookup(page);
  await select(page, practice);
  await checkbox(page).check();
  await submit(page).click();
  await page.getByText("synthetic audited body", { exact: true }).waitFor();
  assert.equal(bodyCalls(calls)[0].body.kind, "practice_body");
  assert.equal(bodyCalls(calls)[0].body.expectedOwnerId, accountId);
});

test("a filtered empty catalog page keeps an explicit path to remaining resources", async (t) => {
  const { page, state } = await open(t);
  state.resources = [];
  state.nextCursor = "synthetic-filtered-cursor";
  await username(page).fill(target.username);
  await page.getByRole("button", { name: "查询用户与资源" }).click();
  await page
    .getByText("本批暂无可读资源，可继续加载更多资源。", { exact: true })
    .waitFor();
  assert.equal(await checkbox(page).isDisabled(), true);
  state.resources = [original];
  state.nextCursor = null;
  await page.getByRole("button", { name: "加载更多资源" }).click();
  await page
    .getByText("资源目录已核对。请选择正文类型和具体资源。", { exact: true })
    .waitFor();
  await select(page);
  assert.equal(await checkbox(page).isEnabled(), true);
});
