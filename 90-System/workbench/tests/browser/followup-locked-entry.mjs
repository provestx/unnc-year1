// Production drill entry for an account without private learning.
// Synthetic loopback only: no production login, data, or model calls.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "followup-locked-entry-"));
const version = "unnc-stage2-v1";
const account = "11111111-1111-4111-8111-111111111111";
const date = "2026-10-16T09:00:00.000Z";
const csrf = "a".repeat(64);
const lockReason = "当前账号未开放精细追问";
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {createRoot} from "react-dom/client";import Workbench from ${JSON.stringify(path.join(app, "app/page.tsx"))};createRoot(document.getElementById("root")).render(<Workbench/>);`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: {
    ".css": "css",
    ".svg": "dataurl",
    ".woff": "dataurl",
    ".woff2": "dataurl",
  },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "stub-pdfjs-cmaps",
      setup(buildApi) {
        buildApi.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, () => ({
          path: "pdfjs-cmaps-stub",
          namespace: "pdfjs-cmaps-stub",
        }));
        buildApi.onLoad(
          { filter: /.*/, namespace: "pdfjs-cmaps-stub" },
          () => ({
            contents:
              'export const adobeCmapLicense="Adobe Systems Incorporated\\nRedistributions in binary form";export async function readPackedCMap(){throw new Error("parser_engine");}',
            loader: "js",
          }),
        );
      },
    },
    {
      name: "synthetic-public-metadata",
      setup(api) {
        api.onResolve({ filter: /^virtual:/ }, (args) => ({
          path: args.path,
          namespace: "synthetic",
        }));
        api.onLoad({ filter: /.*/, namespace: "synthetic" }, (args) => ({
          contents: `export default ${JSON.stringify(args.path === "virtual:study-quotes" ? ["Synthetic UI check"] : "1.1.0-synthetic")}; export const appCommit = "synthetic";`,
          loader: "js",
        }));
      },
    },
  ],
});
const compiledCss = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;
const server = http.createServer((_request, response) => {
  const url = new URL(_request.url, "http://local");
  if (url.pathname === "/harness.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end(fs.readFileSync(path.join(temp, "harness.js")));
    return;
  }
  if (url.pathname === "/harness.css") {
    response.writeHead(200, { "Content-Type": "text/css" });
    response.write(compiledCss + "\n");
    response.end(
      fs.existsSync(path.join(temp, "harness.css"))
        ? fs.readFileSync(path.join(temp, "harness.css"))
        : "",
    );
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

function workspace() {
  return {
    today: "2026-10-16",
    end: "2026-10-22",
    week: "未登记",
    readAt: date,
    project: "Synthetic private account",
    storageMode: "cloud",
    userRole: "user",
    account: { id: account, username: "Synthetic", role: "user" },
    accountPreview: true,
    courses: [],
    tasks: [],
    questions: [],
    sessions: [],
    feedback: [],
    recordings: null,
    sync: {
      notionReadAt: null,
      notionComplete: true,
      notionTotal: 0,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
    taskSync: { authority: "website", schemaReady: true, readAt: date },
  };
}

async function open(learning) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const posts = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const principal = {
    contractVersion: version,
    kind: "account",
    accountId: account,
    dataOwner: account,
    username: "Synthetic",
    role: "user",
    grantRevision: "test-1",
    capabilities: learning
      ? ["own:learning:read", "own:learning:write", "own:learning:grade"]
      : ["own:uploads:write"],
  };
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/auth/me")
      return route.continue();
    if (request.method() !== "GET")
      posts.push({ path: url.pathname, method: request.method() });
    const json = (value, headers = {}) =>
      route.fulfill({
        json: value,
        headers: {
          ...(request.headers()["x-workbench-read-scope"] === "1"
            ? {
                "X-Workbench-Read-Owner": account,
                "X-Workbench-Read-Grant": encodeURIComponent("test-1"),
              }
            : {}),
          ...headers,
        },
      });
    if (url.pathname === "/auth/me")
      return json({
        account: { id: account, username: "Synthetic", role: "user" },
        accountPreview: true,
        csrfToken: csrf,
      });
    if (url.pathname === "/api/public/maintenance")
      return json({
        enabled: false,
        message: "",
        retryAfter: 60,
        estimatedRestoreAt: "稍后",
      });
    if (["/api/local/data", "/api/local/tasks/data"].includes(url.pathname))
      return json(workspace());
    if (url.pathname === "/api/local/v2/me")
      return json(principal, { "X-Stage2-Model-Mode": "synthetic" });
    if (url.pathname === "/api/local/v2/model-status")
      return json(
        {
          contractVersion: version,
          accountId: account,
          grantRevision: "test-1",
        },
        { "X-Stage2-Model-Mode": "synthetic" },
      );
    if (url.pathname === "/api/local/v2/courses")
      return json({ contractVersion: version, courses: [] });
    if (url.pathname === "/api/local/v2/course-preferences")
      return json({ contractVersion: version, preferences: [], courses: [] });
    if (url.pathname === "/api/local/v2/materials/mine")
      return json({ contractVersion: version, materials: [] });
    if (url.pathname === "/api/local/v2/materials/trash")
      return json({ contractVersion: version, materials: [] });
    if (url.pathname === "/api/local/v2/learning/tutorial-completion")
      return json({ contractVersion: version, complete: true });
    return json({ contractVersion: version });
  });
  return { context, page, posts, errors };
}

async function shot(page, name) {
  const dir = "/opt/cursor/artifacts";
  if (!fs.existsSync(dir)) return;
  await page.screenshot({
    path: path.join(dir, name + ".png"),
    fullPage: true,
  });
}

test("a signed-in account without private learning sees the drill lock and cannot start a followup", async () => {
  const { context, page, posts, errors } = await open(false);
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(origin + "/today");
    await page.getByRole("button", { name: "打开导航" }).click();
    const drillLink = page.getByRole("link", { name: "精细追问", exact: true });
    await drillLink.waitFor();
    assert.equal(
      await page.getByText("权限待确认", { exact: true }).count(),
      1,
    );
    await drillLink.click();
    await page.waitForURL("**/practice/drill");
    const reason = page.getByText(lockReason, { exact: true });
    await reason.waitFor();
    assert.equal(await reason.isVisible(), true);
    const locked = page.getByRole("button", { name: "精细追问", exact: true });
    assert.equal(await locked.isVisible(), true);
    assert.equal(await locked.isDisabled(), true);
    assert.equal(await locked.getAttribute("title"), lockReason);
    assert.equal(
      await page
        .getByRole("heading", { name: "回忆练习与批改暂未开放", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("region", { name: "精细追问首页", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "开始一个小问题", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "开始这题追问", exact: true })
        .count(),
      0,
    );
    await page.setViewportSize({ width: 390, height: 800 });
    await shot(page, "followup-locked-entry-mobile");
    await page.setViewportSize({ width: 1280, height: 800 });
    await shot(page, "followup-locked-entry-desktop");
    await page.goto(origin + "/practice/recall");
    await page
      .getByRole("heading", { name: "回忆练习与批改暂未开放", exact: true })
      .waitFor();
    assert.equal(await page.getByText(lockReason, { exact: true }).count(), 0);
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("an account with private learning still opens the drill picker without the lock", async () => {
  const { context, page, posts, errors } = await open(true);
  try {
    await page.goto(origin + "/practice/drill");
    await page
      .getByRole("region", { name: "精细追问首页", exact: true })
      .waitFor();
    assert.equal(await page.getByText(lockReason, { exact: true }).count(), 0);
    assert.equal(
      await page
        .getByRole("heading", { name: "回忆练习与批改暂未开放", exact: true })
        .count(),
      0,
    );
    await page
      .locator(".practice-root-entry button")
      .filter({ hasText: "练错题" })
      .filter({ hasText: "系统提问，你来回答" })
      .waitFor();
    await page.getByRole("combobox", { name: "帮我理解，选择资料" }).waitFor();
    await shot(page, "followup-permitted-entry-desktop");
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
