// Local synthetic browser evidence only. Run from any directory:
// node name-race-repro.mjs --baseline  (1198185 editor, confirms stale projection)
// node name-race-repro.mjs             (working editor, verifies GET recovery)
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";

const app = path.resolve(import.meta.dirname, "../..");
const baseline = process.argv.includes("--baseline");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = "99999999-9999-4999-8999-999999999999";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const courseId = "11111111-1111-4111-8111-111111111111";
const pageSource = fs.readFileSync(app + "/app/page.tsx", "utf8");
const guard = pageSource.slice(
  pageSource.indexOf("    const guardedFetch: typeof window.fetch ="),
  pageSource.indexOf("    const interactionEvents ="),
);
assert.ok(guard.includes("invalidatePrivateReads"));
const contents = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Stage2Workspace} from '${app}/app/stage2-workspace.tsx';
import {ViewReadCacheProvider} from '${app}/hooks/use-retained-state.tsx';
import {invalidatePrivateReads,revalidateResultQueries,activateDeviceReadScope,deviceReadEpoch} from '${app}/lib/device-result-cache.ts';
import {READ_SCOPE_REQUEST,PrivateReadScopeError,scopedPrivateReadResponse} from '${app}/lib/private-read-scope.ts';
import {PERSONAL_MATERIAL_FORMAT_HEADER,PERSONAL_MATERIAL_FORMAT} from '${app}/lib/materials/wire-format.ts';
const owner='${owner}', previousFetch=window.fetch;
const confirmedAccountSession={current:{account:{id:owner}}};
const confirmedReadScope={current:{ownerId:owner,grantRevision:'one'}};
${guard}
activateDeviceReadScope(owner,'one');
window.epoch=()=>deviceReadEpoch(owner);
window.nameEvents=[];
window.addEventListener('material-name-changed',e=>window.nameEvents.push({epoch:deviceReadEpoch(owner),detail:e.detail}));
const principal={kind:'account',accountId:owner,dataOwner:owner,username:'provest',role:'user',capabilities:['own:uploads:write','own:intake:confirm','own:learning:read','own:learning:write'],grantRevision:'one'};
createRoot(document.getElementById('root')).render(<ViewReadCacheProvider accountId={owner} scope={owner}><Stage2Workspace presentation="inline" principal={principal} csrfToken="synthetic" mode="disabled" learningEnabled={false} materialLifecycleEnabled={false} currentCourseId="${courseId}" onChanged={()=>{}} onProtectionChange={()=>{}} /></ViewReadCacheProvider>);
`;
const built = await build({
  stdin: { contents, loader: "tsx", resolveDir: app },
  absWorkingDir: app,
  outfile: "/tmp/not-written-review-harness.js",
  write: false,
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: baseline
    ? [
        {
          name: "original-editor-only",
          setup(b) {
            b.onLoad({ filter: /\/MaterialNameEditor\.tsx$/ }, () => ({
              loader: "tsx",
              resolveDir: app + "/app/materials",
              contents: execFileSync(
                "git",
                [
                  "show",
                  "1198185:90-System/workbench/app/materials/MaterialNameEditor.tsx",
                ],
                { cwd: app, encoding: "utf8" },
              ),
            }));
          },
        },
      ]
    : [],
});
let name = "Original.pdf",
  revision = null,
  holdName = false,
  releaseName;
let failMine = false,
  nameReads = 0;
const posts = [];
const canonical = (v) =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://fixture");
  const json = (v, status = 200) => {
    const headers = { "Content-Type": "application/json" };
    if (req.headers["x-workbench-read-scope"] === "1" && status === 200) {
      headers["X-Workbench-Read-Owner"] = owner;
      headers["X-Workbench-Read-Grant"] = "one";
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(v));
  };
  if (u.pathname === "/harness.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end(built.outputFiles.find((x) => x.path.endsWith(".js")).text);
  }
  if (!u.pathname.startsWith("/api/")) {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(
      '<!doctype html><meta charset="UTF-8"><div id="root"></div><script src="/harness.js"></script>',
    );
  }
  let body = "";
  for await (const b of req) body += b;
  if (u.pathname.endsWith("/courses"))
    return json({
      contractVersion: "unnc-stage2-v1",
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
  if (u.pathname.endsWith("/materials/mine"))
    return failMine
      ? json({}, 503)
      : json({
          contractVersion: "unnc-stage2-v1",
          materials: [
            {
              materialVersionId: id,
              filename: "Original.pdf",
              displayName: name,
              nameRevision: revision,
              courseId,
              committedAt: "2026-10-25T00:00:00Z",
            },
          ],
        });
  if (u.pathname.endsWith("/materials/preview"))
    return json({
      contractVersion: "unnc-stage2-v1",
      materialVersionId: id,
      personalOriginal: null,
    });
  if (u.pathname.endsWith("/materials/name")) {
    if (req.method === "POST") {
      const { contractVersion, ...input } = JSON.parse(body);
      assert.equal(contractVersion, "unnc-stage2-v1");
      assert.equal(input.expectedRevision, revision);
      posts.push(input);
      name = input.displayName;
      revision = randomUUID();
      return json({
        operationId: input.operationId,
        requestHash: createHash("sha256")
          .update(canonical({ ownerId: owner, input }))
          .digest("hex"),
        material: {
          materialVersionId: id,
          displayName: name,
          revision,
          originalFilename: "Original.pdf",
        },
      });
    }
    nameReads++;
    const snapshot = {
      materialVersionId: id,
      displayName: name,
      revision,
      originalFilename: "Original.pdf",
    };
    if (holdName) {
      holdName = false;
      await new Promise((resolve) => (releaseName = resolve));
    }
    return json(snapshot);
  }
  return json({}, 404);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.route("**/*", (route) =>
  new URL(route.request().url()).origin === origin
    ? route.continue()
    : route.abort(),
);
try {
  await page.goto(origin);
  await page.getByRole("button", { name: "Original.pdf", exact: true }).click();
  await page.getByRole("button", { name: "编辑资料名称", exact: true }).click();
  await page.getByLabel("资料显示名称", { exact: true }).fill("Earlier A");
  holdName = true;
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  for (let n = 0; !releaseName && n < 100; n++) await page.waitForTimeout(20);
  assert.ok(releaseName);
  const heldEpoch = await page.evaluate(() => window.epoch());
  await page.evaluate(
    async ({ id, revision }) => {
      await fetch("/api/local/v2/materials/name", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": "synthetic",
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          materialVersionId: id,
          expectedRevision: revision,
          displayName: "Latest B",
        }),
      });
    },
    { id, revision },
  );
  await page.getByRole("button", { name: "Latest B", exact: true }).waitFor();
  const latestEpoch = await page.evaluate(() => window.epoch());
  assert.ok(latestEpoch > heldEpoch);
  // A subsequent list outage must retain the confirmed B, not project stale A.
  failMine = true;
  releaseName();
  await page.waitForFunction(() => window.nameEvents.length === 1);
  await page
    .getByRole("button", { name: "编辑资料名称", exact: true })
    .waitFor();
  await page
    .getByText("以下是上次成功读取的资料；最新列表尚未确认。", { exact: true })
    .waitFor();
  const expected = baseline ? "Earlier A" : "Latest B";
  await page.getByRole("button", { name: expected, exact: true }).waitFor();
  const observed = await page.evaluate(
    ({ owner }) => ({
      epoch: window.epoch(),
      events: window.nameEvents,
      headings: [...document.querySelectorAll("h3")].map((x) => x.textContent),
      stored: JSON.parse(
        localStorage.getItem(
          "unnc:device-result:v2:" + owner + ":materials:library",
        ),
      )?.value,
    }),
    { owner },
  );
  assert.equal(name, "Latest B");
  assert.ok(observed.headings.includes(expected));
  assert.equal(observed.stored[0].displayName, expected);
  assert.equal(observed.events[0].detail.material.displayName, expected);
  assert.equal(
    posts.length,
    2,
    "one A POST and one deliberately induced B POST; recovery adds no POST",
  );
  assert.equal(
    nameReads,
    baseline ? 2 : 3,
    "fixed editor discards A and performs exactly one recovery GET",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        baseline,
        result: baseline
          ? "CONFIRMED stale read projects A into UI and device cache"
          : "PASS stale A rejected; one GET recovers B without POST replay",
        serverName: name,
        heldEpoch,
        latestEpoch,
        nameReads,
        postCount: posts.length,
        observed,
      },
      null,
      2,
    ),
  );
} finally {
  releaseName?.();
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
