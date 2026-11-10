// Synthetic local transport only; no production accounts or data.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "course-recovery-"));
const account = randomUUID(),
  other = randomUUID(),
  course = randomUUID();
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {CourseCreator} from './app/intake/CourseCreator';const account=new URL(location.href).searchParams.get('account');createRoot(document.querySelector('#root')).render(<CourseCreator accountId={account} csrfToken='fixture' onCreated={c=>document.querySelector('#result').textContent=c.courseId}/>);`,
    resolveDir: root,
    sourcefile: "harness.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
const calls = [];
const server = http.createServer(async (req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (req.url === "/api/local/v2/courses") {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const input = JSON.parse(Buffer.concat(chunks));
    calls.push(input);
    res.setHeader("Content-Type", "application/json");
    if (calls.length === 1) {
      res.writeHead(503);
      return res.end(JSON.stringify({ error: { code: "UNAVAILABLE" } }));
    }
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        course: {
          courseId: course,
          name: input.name,
          code: input.code.toUpperCase(),
          academicYear: input.academicYear,
          term: input.term,
          aliases: [],
        },
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<div id="root"></div><div id="result"></div><script src="/app.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage(),
    origin = `http://127.0.0.1:${server.address().port}`;
  await page.goto(`${origin}/?account=${account}`);
  await page.getByLabel("课程名称", { exact: true }).fill("Synthetic course");
  await page.getByLabel("课程代码（选填）", { exact: true }).fill("BAD-CODE");
  await page.getByRole("button", { name: "创建课程", exact: true }).click();
  await page.getByText(/课程代码只用英文字母和数字/).waitFor();
  assert.equal(calls.length, 0);
  assert.equal(
    await page.evaluate(
      (key) => sessionStorage.getItem(key),
      `course-create:v1:${account}`,
    ),
    null,
  );
  await page.getByLabel("课程代码（选填）", { exact: true }).fill("");
  await page.getByRole("button", { name: "创建课程", exact: true }).click();
  await page.getByText(/网络不稳定，请点击“重试”以完成创建/).waitFor();
  await page.goto(`${origin}/?account=${other}`);
  await page.getByRole("button", { name: "创建课程", exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("课程名称", { exact: true }).inputValue(),
    "",
  );
  await page.goto(`${origin}/?account=${account}`);
  await page.getByRole("button", { name: "重试" }).click();
  await page.locator("#result").getByText(course).waitFor();
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(
    await page.evaluate(
      (key) => sessionStorage.getItem(key),
      `course-create:v1:${account}`,
    ),
    null,
  );
  await page.evaluate(
    (key) => sessionStorage.setItem(key, "{broken"),
    `course-create:v1:${account}`,
  );
  await page.reload();
  await page
    .getByRole("alert")
    .getByText(/创建状态确认中/)
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "创建课程", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await page.evaluate(
      (key) => sessionStorage.getItem(key),
      `course-create:v1:${account}`,
    ),
    "{broken",
  );
  const noStorage = await browser.newPage();
  await noStorage.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    Storage.prototype.setItem = () => {
      throw new DOMException("blocked", "SecurityError");
    };
  });
  await noStorage.goto(`${origin}/?account=${other}`);
  await noStorage.getByText(/网络不稳定，请点击“重试”以完成创建/).waitFor();
  await noStorage
    .getByLabel("课程名称", { exact: true })
    .fill("Another synthetic course");
  await noStorage
    .getByRole("button", { name: "创建课程", exact: true })
    .click();
  await noStorage.locator("#result").getByText(course).waitFor();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
