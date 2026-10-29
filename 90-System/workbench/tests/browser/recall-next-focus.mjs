import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recall-next-focus-"));
const owner = randomUUID(),
  sid = randomUUID(),
  mid = randomUUID(),
  qid = "Q1",
  aid = randomUUID();
const session = {
  ownerId: owner,
  sessionId: sid,
  revision: randomUUID(),
  mode: "recall",
  source: {
    selection: {
      materialVersionId: mid,
      setId: randomUUID(),
      setRevision: "one",
      questionIds: [qid],
    },
    questions: [
      {
        questionId: qid,
        prompt: "Synthetic question",
        sources: [{ page: 1, excerptHash: "a".repeat(64) }],
      },
    ],
    fingerprint: "b".repeat(64),
  },
  answers: [
    {
      answerId: aid,
      questionId: qid,
      text: "Synthetic answer",
      savedAt: "2026-10-28T10:00:00.000Z",
      grade: null,
    },
  ],
  job: null,
  state: "active",
  createdAt: "2026-10-28T10:00:00.000Z",
  updatedAt: "2026-10-28T10:00:00.000Z",
  archivedAt: null,
  retentionUntil: null,
};
const css = await require("postcss")([
  require("@tailwindcss/postcss")(),
]).process(fs.readFileSync(app + "/app/globals.css", "utf8"), {
  from: app + "/app/globals.css",
});
fs.writeFileSync(dir + "/global.css", css.css);
const source = `import {createRoot} from 'react-dom/client'; import {RecallAnswerPage} from './app/learning/RecallAnswerPage'; import {guideControl} from './hooks/use-guide-locator'; const no=()=>{};window.control=()=>guideControl(document.querySelector('.recall-answer-next'))?.tagName;const render=()=>createRoot(document.getElementById('root')).render(<div className='paper-workbench'><RecallAnswerPage session={${JSON.stringify(session)}} locked={false} pending={false} conflict={false} gradeable={true} grading={false} gradeRequestPending={true} aiEnabled={true} messages={null} onSave={async()=>undefined} onGrade={no} onRefresh={no} onBack={no} onDraftChange={no}/></div>);if(location.pathname==='/delay')setTimeout(render,500);else render();`;
await build({
  stdin: { contents: source, resolveDir: app, loader: "tsx" },
  outfile: dir + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".css": "css" },
});
const server = http.createServer((req, res) => {
  if (
    req.url === "/app.js" ||
    req.url === "/app.css" ||
    req.url === "/global.css"
  ) {
    res.setHeader(
      "Content-Type",
      req.url.endsWith(".css") ? "text/css" : "text/javascript",
    );
    return res.end(fs.readFileSync(dir + req.url));
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(
    '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/global.css"><link rel="stylesheet" href="/app.css"><input id="external" aria-label="other input"><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  for (const width of [375, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => console.error("pageerror", e));
    page.setDefaultTimeout(6000);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator(".recall-answer-next").waitFor();
    await page.waitForTimeout(150);
    const info = await page.evaluate(() => {
      const f = document.querySelector(".recall-answer-next"),
        a = document.activeElement,
        c = getComputedStyle(f);
      return {
        active: a?.tagName,
        activeClass: a?.className,
        footerOutline: c.outlineStyle,
        footerWidth: c.outlineWidth,
        footerColor: c.outlineColor,
        guideTarget: window.control(),
      };
    });
    console.log(width, JSON.stringify(info));
    await page.screenshot({
      path: `/tmp/recall-next-${process.env.EXPECT_BEFORE ? "before" : "after"}-${width}.png`,
      fullPage: true,
    });
    if (process.env.EXPECT_BEFORE) {
      assert.equal(info.active, "FOOTER");
      assert.equal(info.footerOutline, "solid");
      assert.equal(info.footerWidth, "2px");
    } else {
      assert.notEqual(info.active, "FOOTER");
      assert.equal(info.footerOutline, "none");
      assert.ok(["BUTTON", "A"].includes(info.guideTarget));
      await page.keyboard.press("Shift+Tab");
      const focused = await page.evaluate(() => ({
        tag: document.activeElement.tagName,
        outline: getComputedStyle(document.activeElement).outlineStyle,
      }));
      console.log("keyboard target", JSON.stringify(focused));
      assert.ok(["BUTTON", "A", "TEXTAREA", "SELECT"].includes(focused.tag));
      assert.notEqual(focused.outline, "none");
    }
    await page.close();
  }
  if (!process.env.EXPECT_BEFORE) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/delay`);
    await page.locator("#external").fill("still typing");
    await page.locator(".recall-answer-next").waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "external",
    );
    assert.equal(await page.locator("#external").inputValue(), "still typing");
    await page.close();
    console.log("delayed mount preserves active editor");
  }
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
