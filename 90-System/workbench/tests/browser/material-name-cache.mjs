import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync("/tmp/personal-ui-review-");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
test("rename invalidates an older pending materials read and updates list, preview and practice picker", async () => {
  const owner = "99999999-9999-4999-8999-999999999999",
    id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    courseId = "11111111-1111-4111-8111-111111111111",
    originalId = "88888888-8888-4888-8888-888888888888",
    receiptId = "77777777-7777-4777-8777-777777777777";
  let displayName = "Original.pdf",
    revision = null,
    holdMine = false,
    releaseMine;
  const calls = [];
  const sorted = (v) =>
    JSON.stringify(v, (_k, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, x[k]]),
          )
        : x,
    );
  const material = () => ({
    materialVersionId: id,
    filename: "Original.pdf",
    displayName,
    nameRevision: revision,
    courseId,
    originalId,
    committedAt: "2026-10-25T00:00:00Z",
  });
  fs.writeFileSync(
    temp + "/entry.tsx",
    `import {createRoot} from 'react-dom/client';import {useState} from 'react';import {Stage2Workspace} from '${app}/app/stage2-workspace.tsx';import {ViewReadCacheProvider} from '${app}/hooks/use-retained-state.tsx';const principal={kind:'account',accountId:'${owner}',dataOwner:'${owner}',username:'provest',role:'user',capabilities:['own:uploads:write','own:intake:confirm','own:learning:read','own:learning:write'],grantRevision:'one'};function Harness(){const[p,setP]=useState('inline');window.presentation=setP;return <ViewReadCacheProvider scope="${owner}"><Stage2Workspace presentation={p} principal={principal} csrfToken="synthetic" mode="disabled" learningEnabled={false} materialLifecycleEnabled={false} currentCourseId="${courseId}" onChanged={()=>{}} onProtectionChange={()=>{}} /></ViewReadCacheProvider>};createRoot(document.getElementById('root')).render(<Harness/>);`,
  );
  await build({
    entryPoints: [temp + "/entry.tsx"],
    outfile: temp + "/harness.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [app + "/node_modules"],
    tsconfig: app + "/tsconfig.json",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://local.invalid");
    const json = (v, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end(fs.readFileSync(temp + "/harness.js"));
    }
    if (!u.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(
        '<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><style>.practice-upload-card-inline{position:static;margin:0} [hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
      );
    }
    let raw = "";
    for await (const b of req) raw += b;
    let body = raw ? JSON.parse(raw) : null;
    calls.push({ path: u.pathname, method: req.method, body });
    const v = "unnc-stage2-v1";
    if (u.pathname.endsWith("/courses"))
      return json({
        contractVersion: v,
        courses: [
          {
            courseId,
            academicYear: "2026-2027",
            term: "semester_1",
            name: "Course",
            code: "C1",
            aliases: [],
          },
        ],
      });
    if (u.pathname.endsWith("/materials/mine")) {
      const snapshot = material();
      if (holdMine) {
        holdMine = false;
        await new Promise((resolve) => (releaseMine = resolve));
      }
      return json({ contractVersion: v, materials: [snapshot] });
    }
    if (u.pathname.endsWith("/materials/preview"))
      return json({
        contractVersion: v,
        materialVersionId: id,
        personalOriginal: { materialVersionId: id, originalId, receiptId },
      });
    if (u.pathname.endsWith("/materials/name")) {
      if (req.method === "POST") {
        displayName = body.displayName.trim();
        revision = randomUUID();
        const { contractVersion, ...input } = body;
        void contractVersion;
        return json({
          operationId: body.operationId,
          requestHash: createHash("sha256")
            .update(sorted({ ownerId: owner, input }))
            .digest("hex"),
          material: {
            materialVersionId: id,
            displayName,
            revision,
            originalFilename: "Original.pdf",
          },
        });
      }
      return json({
        materialVersionId: id,
        displayName,
        revision,
        originalFilename: "Original.pdf",
      });
    }
    return json({}, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  try {
    await page.goto(origin);
    await page
      .getByRole("button", { name: "Original.pdf", exact: true })
      .click();
    await page
      .getByRole("button", { name: "编辑资料名称", exact: true })
      .click();
    await page
      .getByLabel("资料显示名称", { exact: true })
      .fill("Renamed title");
    holdMine = true;
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("material-name-changed")),
    );
    await page.waitForTimeout(150);
    if (!releaseMine) throw Error("older GET not started");
    await page.getByRole("button", { name: "保存名称", exact: true }).click();
    await page
      .getByRole("button", { name: "编辑资料名称", exact: true })
      .waitFor();
    releaseMine();
    await page.waitForTimeout(350);
    await page
      .getByRole("button", { name: "Renamed title", exact: true })
      .waitFor();
    assert.match(
      await page.locator("#owned-material-library").innerText(),
      /Renamed title/,
    );
    assert.equal(
      await page.locator("h3").filter({ hasText: "Renamed title" }).count(),
      1,
    );
    assert.ok(
      calls.filter((call) => call.path.endsWith("/materials/mine")).length >= 3,
      "a fresh read follows the invalidated pending read",
    );
    await page.evaluate(() => window.presentation("practice"));
    await page
      .getByRole("option", { name: "Renamed title", exact: true })
      .waitFor({ state: "attached" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
