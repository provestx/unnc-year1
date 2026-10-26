// Current personal-preview React/Chromium flows. No public qualification grant,
// shared clean source, live account or model dispatch exists in this harness.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "personal-preview-")),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const version = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  original = "88888888-8888-4888-8888-888888888888",
  receipt = "77777777-7777-4777-8777-777777777777";
const previewPath = "/api/local/v2/materials/preview",
  questionPath = "/api/local/v2/materials/initial-questions";
const descriptor = (id = version) => ({
  materialVersionId: id,
  originalId: original,
  receiptId: receipt,
  initialQuestions: "ready",
});
const questions = (id = version, prompt = "MY_PRIVATE_QUESTION") => ({
  setId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  materialVersionId: id,
  revision: "private-original-v1:" + "d".repeat(64),
  provenance: "private_original",
  questions: [
    {
      questionId: "PRIVATE-1",
      prompt,
      sources: [{ page: 1, excerptHash: "d".repeat(64) }],
      sourceText: [
        { page: 1, excerptHash: "d".repeat(64), text: "MY_PRIVATE_SOURCE" },
      ],
    },
  ],
});
let browser, server, origin;
const scenarios = new Map();
const json = (res, data, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
before(async () => {
  fs.writeFileSync(
    path.join(temp, "entry.tsx"),
    `import {createRoot} from 'react-dom/client';import{flushSync}from'react-dom';import{MaterialPreview}from ${JSON.stringify(path.join(app, "app/materials/material-preview.tsx"))};const root=createRoot(document.getElementById('root'));window.render=(patch)=>{window.props={...window.props,...patch};flushSync(()=>root.render(<MaterialPreview {...window.props}/>))};window.render({materialVersionId:${JSON.stringify(version)},csrfToken:'synthetic',personalOriginal:null,isOwned:true});`,
  );
  await build({
    entryPoints: [path.join(temp, "entry.tsx")],
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(app, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(fs.readFileSync(path.join(temp, "harness.js")));
      return;
    }
    const key =
        String(req.headers.cookie ?? "").match(/scenario=([^;]+)/)?.[1] ??
        url.searchParams.get("scenario"),
      s = scenarios.get(key);
    if (!s) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const id = url.searchParams.get("materialVersionId");
      s.calls.push({ path: url.pathname, method: req.method, id });
      if (url.pathname === previewPath) {
        const response = {
          contractVersion: "unnc-stage2-v1",
          materialVersionId: id,
          personalOriginal: s.noOriginal ? null : descriptor(id),
        };
        if (s.invalid)
          response.personalOriginal = {
            ...descriptor(other),
            privateStorageKey: "DENIED",
          };
        if (s.failures) {
          s.failures--;
          json(res, {}, 503);
          return;
        }
        if (s.previewGate && id === version) await s.previewGate;
        json(res, response);
        return;
      }
      if (url.pathname === questionPath) {
        const response = s.wrongQuestions
          ? questions(other)
          : questions(
              id,
              id === version ? "OLD_SCOPE_QUESTION" : "NEW_SCOPE_QUESTION",
            );
        if (s.questionGate && id === version) await s.questionGate;
        if (s.questionFailures) {
          s.questionFailures--;
          json(res, {}, 503);
          return;
        }
        json(res, response);
        return;
      }
      json(res, {}, 404);
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Set-Cookie": "scenario=" + key + "; Path=/",
    });
    res.end(
      '<meta name="viewport" content="width=device-width"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
  await new Promise((r) => server?.close(r));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function open(t, options = {}) {
  const key = crypto.randomUUID(),
    s = { calls: [], ...options };
  scenarios.set(key, s);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  const external = [],
    errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin + "/?scenario=" + key);
  await page.getByRole("region", { name: "此版本课件预览" }).waitFor();
  return { page, s, external, errors };
}
const originalLink = (page) =>
  page.getByRole("link", { name: "我的私人原件", exact: true });
const questionButton = (page) =>
  page.getByRole("button", { name: "查看回忆题", exact: true });
async function ready(page) {
  await originalLink(page).waitFor();
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll("p")].some(
        (p) => p.textContent === "正在读取本人资料状态。",
      ),
  );
}
async function isolation(view) {
  assert.deepEqual(view.external, []);
  assert.deepEqual(view.errors, []);
  assert.ok(
    view.s.calls.every(
      (call) =>
        [previewPath, questionPath].includes(call.path) &&
        call.method === "GET",
    ),
  );
  assert.equal(
    await view.page.getByRole("link", { name: /净副本/ }).count(),
    0,
  );
  assert.equal(await view.page.locator(".contributor-badge").count(), 0);
}
test("owner preview reads only a current personal descriptor, and original stays private", async (t) => {
  const v = await open(t);
  await ready(v.page);
  assert.equal(
    await originalLink(v.page).getAttribute("href"),
    "/api/local/v2/materials/original?originalId=" + original,
  );
  assert.equal(
    await originalLink(v.page).getAttribute("rel"),
    "noopener noreferrer",
  );
  assert.equal(await questionButton(v.page).isEnabled(), true);
  await isolation(v);
});
test("temporary descriptor failure supports keyboard retry on mobile", async (t) => {
  const v = await open(t, { failures: 1 });
  await v.page.getByRole("alert").waitFor();
  assert.equal(await originalLink(v.page).count(), 0);
  const retry = v.page.getByRole("button", {
    name: "重新读取本人资料状态",
    exact: true,
  });
  await retry.focus();
  await v.page.keyboard.press("Enter");
  await ready(v.page);
  assert.equal(await v.page.getByRole("alert").count(), 0);
  assert.equal(v.s.calls.filter((call) => call.path === previewPath).length, 2);
  await isolation(v);
});
test("absent or invalid owner descriptor exposes no original or question action", async (t) => {
  for (const options of [{ noOriginal: true }, { invalid: true }]) {
    const v = await open(t, options);
    await v.page.waitForFunction(
      () => !document.body.textContent.includes("正在读取本人资料状态。"),
    );
    assert.equal(await originalLink(v.page).count(), 0);
    assert.equal(await questionButton(v.page).isDisabled(), true);
    await isolation(v);
  }
});
test("private recall questions render literal text after an explicit action", async (t) => {
  const v = await open(t);
  await ready(v.page);
  await questionButton(v.page).click();
  await v.page.getByText("OLD_SCOPE_QUESTION", { exact: true }).waitFor();
  assert.equal(
    v.s.calls.filter((call) => call.path === questionPath).length,
    1,
  );
  await isolation(v);
});
test("foreign-version question response is rejected and keeps a retryable owner action", async (t) => {
  const v = await open(t, { wrongQuestions: true });
  await ready(v.page);
  await questionButton(v.page).click();
  await v.page.getByRole("alert").waitFor();
  assert.equal(
    await v.page.getByText("OLD_SCOPE_QUESTION", { exact: true }).count(),
    0,
  );
  v.s.wrongQuestions = false;
  await questionButton(v.page).click();
  await v.page.getByText("OLD_SCOPE_QUESTION", { exact: true }).waitFor();
  await isolation(v);
});
test("failed question request preserves the original link and can be retried", async (t) => {
  const v = await open(t, { questionFailures: 1 });
  await ready(v.page);
  await questionButton(v.page).click();
  await v.page.getByRole("alert").waitFor();
  assert.equal(await originalLink(v.page).count(), 1);
  await questionButton(v.page).click();
  await v.page.getByText("OLD_SCOPE_QUESTION", { exact: true }).waitFor();
  await isolation(v);
});
for (const phase of ["preview", "question"])
  test(`late ${phase} response from an old material scope cannot replace the new owner preview`, async (t) => {
    let release;
    const gate = new Promise((r) => (release = r));
    const v = await open(t, { [phase + "Gate"]: gate });
    t.after(() => release());
    if (phase === "question") {
      await ready(v.page);
      await questionButton(v.page).click();
      await v.page.waitForFunction(() =>
        document.body.textContent.includes("正在读取回忆题。"),
      );
    }
    await v.page.evaluate(
      (id) =>
        window.render({
          materialVersionId: id,
          csrfToken: "synthetic-new-scope",
          personalOriginal: null,
        }),
      other,
    );
    await ready(v.page);
    release();
    await questionButton(v.page).click();
    await v.page.getByText("NEW_SCOPE_QUESTION", { exact: true }).waitFor();
    assert.equal(
      await v.page.getByText("OLD_SCOPE_QUESTION", { exact: true }).count(),
      0,
    );
    await isolation(v);
  });
