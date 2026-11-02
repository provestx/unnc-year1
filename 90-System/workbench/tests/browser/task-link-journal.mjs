// Synthetic browser fixture; no real account or production network.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-link-journal-"));
const account = randomUUID(),
  task = randomUUID(),
  material = randomUUID();
const key = `task-material-link:v1:${account}:${task}`;
await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {TaskMaterialLink} from './app/task-material-link'; createRoot(document.querySelector('#root')).render(<TaskMaterialLink accountId='${account}' taskId='${task}' csrfToken='fixture' version='v1' onSaved={()=>{}}/>);`,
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
let posts = 0;
const server = http.createServer((req, res) => {
  if (req.method === "POST") {
    posts++;
    res.writeHead(500);
    return res.end();
  }
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (req.url === "/api/local/v2/materials/mine") {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materials: [
          {
            materialVersionId: material,
            filename: "synthetic.pdf",
            committedAt: "2026-10-29T00:00:00.000Z",
          },
        ],
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(([k]) => localStorage.setItem(k, "{broken"), [key]);
  await page.getByRole("button", { name: "关联练习资料" }).click();
  await page
    .getByRole("alert")
    .getByText(/待确认关联记录无法读取/)
    .waitFor();
  await page
    .getByRole("option", { name: /synthetic.pdf/ })
    .waitFor({ state: "attached" });
  await page.getByLabel("选择资料").selectOption(material);
  assert.equal(
    await page.getByRole("button", { name: "保存关联" }).isDisabled(),
    true,
  );
  assert.equal(
    await page.evaluate((k) => localStorage.getItem(k), key),
    "{broken",
  );
  assert.equal(posts, 0);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
