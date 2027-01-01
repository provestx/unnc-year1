// Real React query/assignment components with built application CSS and synthetic
// loopback replies. No production account, Worker, mutation or model is used.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "admin-target-ui-"));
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
const actorId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const csrf = "synthetic-admin-target-csrf";
const owner = {
  kind: "account",
  accountId: actorId,
  dataOwner: actorId,
  username: "SyntheticOwner",
  role: "platform_owner",
  capabilities: ["platform:admins:assign"],
  grantRevision: "g:owner.o:owner",
};
const target = {
  kind: "account",
  accountId: targetId,
  username: "SyntheticTarget",
  role: "user",
  grantRevision: "g:ungranted.o:-",
};

await build({
  stdin: {
    contents: `import {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {AdminTargetView} from './app/admin/target-view.tsx';
      import './app/account/status-view.css';
      function Harness() {
        const [principal,setPrincipal]=useState(${JSON.stringify(owner)});
        const [revision,setRevision]=useState(0);
        window.controls={setPrincipal,refresh:()=>setRevision(v=>v+1)};
        return <main data-refresh={revision}><details open className='account-management'>
          <summary>平台管理</summary><p>合成账号交互回归</p>
          <AdminTargetView principal={principal} csrfToken=${JSON.stringify(csrf)}/>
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
  } else {
    response.writeHead(404).end();
  }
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
    viewport: { width, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const calls = [],
    errors = [],
    outbound = [];
  const state = {
    target,
    status: 200,
    delay: null,
    assignmentStatus: 201,
    assignmentDelay: null,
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
      query: url.searchParams.get("username"),
      method: request.method(),
      headers: request.headers(),
      body: request.postDataJSON(),
    });
    if (url.pathname === "/api/local/v2/admins/target") {
      const reply = { status: state.status, target: state.target };
      if (state.delay) await state.delay;
      return route.fulfill({
        status: reply.status,
        contentType: "application/json",
        body: JSON.stringify({
          contractVersion: version,
          target: reply.target,
        }),
      });
    }
    if (url.pathname === "/api/local/v2/admins/deactivate") {
      const input = request.postDataJSON();
      return route.fulfill({
        json: {
          contractVersion: version,
          operationId: input.operationId,
          targetAccountId: targetId,
          state: "deactivated",
          revision: "11111111-1111-4111-8111-111111111111",
        },
      });
    }
    assert.equal(url.pathname, "/api/local/v2/admins/assign");
    const input = request.postDataJSON();
    const canonical = JSON.stringify(
      Object.fromEntries(
        Object.keys(input)
          .sort()
          .map((key) => [key, input[key]]),
      ),
    );
    if (state.assignmentDelay) await state.assignmentDelay;
    return route.fulfill({
      status: state.assignmentStatus,
      contentType: "application/json",
      body: JSON.stringify({
        contractVersion: version,
        operationId: input.operationId,
        targetAccountId: input.targetAccountId,
        administrator: input.administrator,
        grantRevision: "g:confirmed.o:-",
        requestHash: createHash("sha256").update(canonical).digest("hex"),
      }),
    });
  });
  t.after(async () => {
    assert.deepEqual(outbound, []);
    assert.deepEqual(errors, []);
    await context.close();
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "平台管理员账号查询" }).waitFor();
  return { page, calls, state };
}
const action = (page) => page.getByRole("checkbox");
const username = (page) => page.getByLabel("完整用户名", { exact: true });
const query = (page) => page.getByRole("button", { name: /查询账号|正在查询/ });
async function lookup(page, name = target.username) {
  await username(page).fill(name);
  await query(page).click();
  await page
    .getByText(`已核对账号：${target.username}`, { exact: false })
    .waitFor();
  assert.equal(await action(page).isEnabled(), true);
}
async function drain(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}
async function geometry(locator) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect(),
      style = getComputedStyle(element);
    return {
      width: rect.width,
      height: rect.height,
      border: parseFloat(style.borderTopWidth),
      background: style.backgroundColor,
      hit: element.contains(
        document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        ),
      ),
    };
  });
}

test("visible query controls and reachable role confirmation at desktop and mobile widths", async (t) => {
  for (const width of [1100, 390]) {
    await t.test(`${width}px`, async (t) => {
      const { page, calls } = await open(t, width);
      assert.equal(
        await action(page).isDisabled(),
        true,
        "No trusted target is intentionally disabled",
      );
      assert.equal(await query(page).isDisabled(), true);
      const inputBox = await geometry(username(page)),
        buttonBox = await geometry(query(page));
      t.diagnostic(JSON.stringify({ width, inputBox, buttonBox }));
      assert.equal(inputBox.hit, true);
      assert.equal(buttonBox.hit, true);
      await lookup(page);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].query, target.username);
      assert.equal(
        await page.getByLabel("任免动作", { exact: true }).count(),
        0,
      );
      assert.match(
        await page.getByLabel("待确认动作").textContent(),
        /SyntheticTarget.*任命为管理员/,
      );
      assert.equal((await geometry(action(page))).hit, true);
      await page.getByRole("checkbox").check();
      assert.equal(
        await page
          .getByRole("button", { name: "确认任免", exact: true })
          .isEnabled(),
        true,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      assert.ok(
        inputBox.height >= 44 && inputBox.width >= 160 && inputBox.border >= 1,
        "Query input needs a visible 44px control boundary",
      );
      assert.ok(
        buttonBox.height >= 44 &&
          buttonBox.width >= 88 &&
          buttonBox.border >= 1,
        "Query button needs a visible control boundary",
      );
    });
  }
});

test("same identity host refresh preserves selected action and confirmation", async (t) => {
  const { page } = await open(t);
  await lookup(page);
  assert.match(
    await page.getByLabel("待确认动作").textContent(),
    /任命为管理员/,
  );
  await page.getByRole("checkbox").check();
  await page.evaluate(() => window.controls.refresh());
  await drain(page);
  assert.match(
    await page.getByLabel("待确认动作").textContent(),
    /任命为管理员/,
  );
  assert.equal(await page.getByRole("checkbox").isChecked(), true);
  await username(page).fill("DifferentTarget");
  assert.equal(await action(page).isDisabled(), true);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

test("query failures, ineligible targets and edited names keep assignment disabled", async (t) => {
  const { page, calls, state } = await open(t);
  for (const value of ["wrong name", "bad/name"]) {
    await username(page).fill(value);
    assert.equal(await query(page).isDisabled(), true);
  }
  assert.equal(calls.length, 0);
  for (const candidate of [
    null,
    { ...target, accountId: actorId },
    { ...target, role: "platform_owner" },
    { ...target, accountId: "invalid" },
  ]) {
    state.target = candidate;
    await username(page).fill(target.username);
    await query(page).click();
    await page.waitForFunction(
      () => !document.querySelector('input:not([type="checkbox"])').disabled,
    );
    assert.equal(await action(page).isDisabled(), true);
  }
  state.status = 403;
  await query(page).click();
  await page
    .getByRole("status")
    .filter({ hasText: "账号查询未完成" })
    .waitFor();
  assert.equal(await action(page).isDisabled(), true);
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
});

test("permission loss clears targets and rejects a late query even if grant revision is unchanged", async (t) => {
  const { page, calls, state } = await open(t);
  let release;
  state.delay = new Promise((resolve) => {
    release = resolve;
  });
  await username(page).fill(target.username);
  await query(page).click();
  await page.waitForFunction(
    () => document.querySelector('input:not([type="checkbox"])').disabled,
  );
  await page.evaluate(
    (owner) => window.controls.setPrincipal({ ...owner, capabilities: [] }),
    owner,
  );
  await page
    .getByRole("heading", { name: "平台管理员账号查询" })
    .waitFor({ state: "hidden" });
  const response = page.waitForResponse((response) =>
    response.url().includes("/admins/target"),
  );
  release();
  await response;
  await drain(page);
  await page.evaluate((owner) => window.controls.setPrincipal(owner), owner);
  await page.getByRole("heading", { name: "平台管理员账号查询" }).waitFor();
  assert.equal(await action(page).isDisabled(), true);
  assert.equal(await username(page).inputValue(), "");
  assert.equal(calls.length, 1);
});

test("permission loss rejects a late assignment receipt without refreshing the revoked target", async (t) => {
  const { page, calls, state } = await open(t);
  await lookup(page);
  let release;
  state.assignmentDelay = new Promise((resolve) => {
    release = resolve;
  });
  assert.match(
    await page.getByLabel("待确认动作").textContent(),
    /任命为管理员/,
  );
  await page.getByRole("checkbox").check();
  const submitted = page.waitForRequest((request) =>
    request.url().includes("/admins/assign"),
  );
  await page.getByRole("button", { name: "确认任免", exact: true }).click();
  await submitted;
  await page.evaluate(
    (owner) => window.controls.setPrincipal({ ...owner, role: "user" }),
    owner,
  );
  await page
    .getByRole("heading", { name: "平台管理员账号查询" })
    .waitFor({ state: "hidden" });
  const response = page.waitForResponse((response) =>
    response.url().includes("/admins/assign"),
  );
  release();
  await response;
  await drain(page);
  await page.evaluate((owner) => window.controls.setPrincipal(owner), owner);
  await page.getByRole("heading", { name: "平台管理员账号查询" }).waitFor();
  assert.equal(await action(page).isDisabled(), true);
  assert.equal(await username(page).inputValue(), "");
  assert.equal(
    calls.length,
    2,
    "A stale successful receipt must not invoke target refresh",
  );
});

test("synthetic assignment retry preserves operation, revision and CSRF then refreshes target", async (t) => {
  const { page, calls, state } = await open(t);
  await lookup(page);
  assert.match(
    await page.getByLabel("待确认动作").textContent(),
    /任命为管理员/,
  );
  state.assignmentStatus = 503;
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "确认任免", exact: true }).click();
  await page.getByRole("alert").waitFor();
  await page.evaluate(() => window.controls.refresh());
  await drain(page);
  assert.equal(
    await action(page).isChecked(),
    true,
    "Unknown result keeps the original confirmation",
  );
  state.assignmentStatus = 201;
  state.target = {
    ...target,
    role: "administrator",
    grantRevision: "g:confirmed.o:-",
  };
  await page.getByRole("button", { name: "用原操作重试" }).click();
  await page
    .getByLabel("待确认动作")
    .filter({ hasText: "撤销管理员权限" })
    .waitFor();
  assert.match(
    await page.locator(".admin-assignment-result").innerText(),
    /任命操作已确认/,
  );
  assert.equal(await action(page).isChecked(), false);
  const assignments = calls.filter((call) => call.method === "POST");
  assert.equal(assignments.length, 2);
  assert.deepEqual(assignments[0].body, assignments[1].body);
  assert.equal(assignments[0].headers["x-workbench-csrf"], csrf);
  assert.equal(assignments[0].body.expectedRevision, target.grantRevision);
  assert.equal(assignments[0].body.targetAccountId, targetId);
  assert.equal(calls.filter((call) => call.method === "GET").length, 2);
});

test("owner must type exact name before permanent deletion on a phone", async (t) => {
  const { page, calls } = await open(t, 320);
  await lookup(page);
  const start = page.getByRole("button", { name: "注销账号", exact: true });
  await start.click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(calls.length, 1);
  await start.click();
  const confirm = page.getByRole("button", { name: "确认注销", exact: true });
  const field = page.locator(".account-close input");
  await field.fill("another");
  assert.ok(await confirm.isDisabled());
  await field.fill(target.username);
  await confirm.click();
  await page.getByText(/已注销。原邮箱/).waitFor();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.targetAccountId, targetId);
  assert.equal(calls[1].headers["x-workbench-csrf"], csrf);
});
