import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
test("course editor preserves an uncertain operation and can hide then restore", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "course-panel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "entry.tsx"),
    `import React,{useCallback,useState} from 'react';import {createRoot} from 'react-dom/client';import {CoursePreferencesPanel} from ${JSON.stringify(path.join(root, "app/intake/CoursePreferencesPanel.tsx"))};function App(){const [prefs,setPrefs]=useState(null);const onPreferences=useCallback(x=>setPrefs(x),[]);return <><CoursePreferencesPanel accountId="11111111-1111-4111-8111-111111111111" csrfToken="synthetic" refreshKey="test" onPreferences={onPreferences}/><output>{JSON.stringify(prefs)}</output></>};createRoot(document.getElementById('root')).render(<App/>);`,
  );
  await build({
    entryPoints: [path.join(dir, "entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const server = http.createServer((req, res) => {
    if (req.url === "/bundle.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(fs.readFileSync(path.join(dir, "bundle.js")));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end('<div id="root"></div><script src="/bundle.js"></script>');
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const chrome =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROMIUM_EXECUTABLE ||
    (fs.existsSync("/usr/bin/chromium")
      ? "/usr/bin/chromium"
      : "/usr/local/bin/google-chrome");
  const browser = await chromium.launch({
    executablePath: chrome,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const courseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    course = {
      courseId,
      name: "Original",
      code: "",
      academicYear: "2026-2027",
      term: "other",
      aliases: [],
    };
  let preferences = [],
    requests = [],
    conflict = false,
    lost = true;
  await page.route("**/api/local/v2/course-preferences", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          contractVersion: "unnc-stage2-v1",
          courses: [course],
          preferences,
        },
      });
    const body = route.request().postDataJSON();
    requests.push(body);
    if (conflict) {
      conflict = false;
      return route.fulfill({
        status: 409,
        json: { error: { code: "REVISION_CONFLICT", retryable: false } },
      });
    }
    if (lost) {
      lost = false;
      return route.abort("failed");
    }
    const revision = crypto.randomUUID();
    const saved = {
      course: {
        courseId: body.courseId,
        academicYear: body.academicYear,
        term: body.term,
        name: body.name,
        code: body.code,
        aliases: [],
      },
      hidden: body.hidden,
      revision,
    };
    preferences = [saved];
    return route.fulfill({
      json: { contractVersion: "unnc-stage2-v1", preference: saved },
    });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "管理课程" }).click();
  await page.getByLabel("选择本人课程").selectOption(courseId);
  await page.getByLabel("课程名称").fill("Corrected");
  await page.getByRole("button", { name: "保存课程信息" }).click();
  await page.getByText(/保存未成功，当前内容已保留/).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "管理课程" }).click();
  await page.getByRole("button", { name: "重新提交" }).click();
  await page.getByText("已保存课程信息。").waitFor();
  assert.deepEqual(requests[1], requests[0]);
  await page.getByRole("button", { name: "在课程页隐藏" }).click();
  await page.getByText("已在课程页隐藏，可在此恢复。").waitFor();
  await page.getByRole("button", { name: "恢复显示" }).click();
  await page.getByText("已保存课程信息。").waitFor();
  assert.equal(requests[2].hidden, true);
  assert.equal(requests[3].hidden, false);
  assert(requests[3].expectedRevision);
  assert.equal(requests[3].courseId, courseId);
  conflict = true;
  const revision = crypto.randomUUID();
  preferences = [
    { course: { ...course, name: "Newer" }, revision, hidden: false },
  ];
  await page.getByLabel("课程名称").fill("My draft");
  await page.getByRole("button", { name: "保存课程信息" }).click();
  await page.getByText(/网站最新信息为 Newer/).waitFor();
  assert.equal(await page.getByLabel("课程名称").inputValue(), "My draft");
  await page.getByRole("button", { name: "确认覆盖课程信息" }).click();
  await page.getByText("已保存课程信息。").waitFor();
  assert.equal(requests[5].expectedRevision, revision);
  assert.notEqual(requests[4].operationId, requests[5].operationId);
  assert.equal(requests[5].name, "My draft");
  await page.evaluate(() =>
    sessionStorage.setItem(
      "course-preference-pending:11111111-1111-4111-8111-111111111111",
      "broken",
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: "管理课程" }).click();
  await page.getByRole("button", { name: "放弃损坏记录并重置" }).click();
  await page.getByLabel("选择本人课程").selectOption(courseId);
  assert.equal(await page.getByLabel("课程名称").inputValue(), "My draft");
  assert.equal(requests.length, 6);
});
