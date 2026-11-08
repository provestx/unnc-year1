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
    `import React,{useCallback,useState} from 'react';import {createRoot} from 'react-dom/client';import ${JSON.stringify(path.join(root, "app/course-workspace.css"))};import ${JSON.stringify(path.join(root, "app/material-directory.css"))};import {CoursePreferencesPanel} from ${JSON.stringify(path.join(root, "app/intake/CoursePreferencesPanel.tsx"))};function App(){const [prefs,setPrefs]=useState(null);const onPreferences=useCallback(x=>setPrefs(x),[]);return <div className="paper-workbench"><div className="workspace"><div className="learning-page"><CoursePreferencesPanel accountId="11111111-1111-4111-8111-111111111111" csrfToken="synthetic" refreshKey="test" onPreferences={onPreferences}/><output>{JSON.stringify(prefs)}</output></div></div></div>};createRoot(document.getElementById('root')).render(<App/>);`,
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
    if (req.url === "/bundle.js" || req.url === "/bundle.css") {
      res.setHeader(
        "Content-Type",
        req.url.endsWith(".css") ? "text/css" : "text/javascript",
      );
      res.end(fs.readFileSync(path.join(dir, req.url.slice(1))));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>',
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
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
  await page.getByText("管理课程信息与隐藏课程").click();
  await page.getByLabel("选择本人课程").selectOption(courseId);
  const courseName = page.getByLabel("课程名称"),
    courseCode = page.getByLabel("课程代码"),
    saveButton = page.getByRole("button", { name: "保存课程信息" }),
    hideButton = page.getByRole("button", { name: "在课程页隐藏" });
  const [nameBox, codeBox, saveBox, hideBox] = await Promise.all([
    courseName.boundingBox(),
    courseCode.boundingBox(),
    saveButton.boundingBox(),
    hideButton.boundingBox(),
  ]);
  assert.ok(nameBox && codeBox && saveBox && hideBox);
  assert.ok(Math.abs(nameBox.y - codeBox.y) < 2, "desktop fields share a row");
  assert.ok(
    hideBox.x >= saveBox.x + saveBox.width + 8,
    "actions are separated",
  );
  assert.ok(
    await courseName.evaluate(
      (el) => parseFloat(getComputedStyle(el).borderTopWidth) >= 1,
    ),
  );
  await page.setViewportSize({ width: 320, height: 900 });
  const [mobileName, mobileCode] = await Promise.all([
    courseName.boundingBox(),
    courseCode.boundingBox(),
  ]);
  assert.ok(
    mobileName &&
      mobileCode &&
      mobileCode.y >= mobileName.y + mobileName.height,
  );
  assert.ok(mobileName.x >= 0 && mobileName.x + mobileName.width <= 320);
  const summary = page.locator(".course-preferences > summary");
  const [titleBox, chevronBox] = await Promise.all([
    summary.locator("span").boundingBox(),
    summary.locator(".course-preferences-chevron").boundingBox(),
  ]);
  assert.ok(titleBox && chevronBox && Math.abs(titleBox.y - chevronBox.y) < 8);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.getByLabel("课程名称").fill("Corrected");
  await page.getByRole("button", { name: "保存课程信息" }).click();
  await page.getByText(/尚未确认更改结果/).waitFor();
  await page.reload();
  await page.getByText("管理课程信息与隐藏课程").click();
  await page.getByRole("button", { name: "重试确认同一次操作" }).click();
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
});
