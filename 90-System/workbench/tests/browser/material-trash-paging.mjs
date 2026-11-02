// Synthetic local browser and HTTP only; no real materials or production access.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trash-paging-")),
  account = randomUUID();
const ids = Array.from({ length: 21 }, () => randomUUID()).sort(),
  stamp = "2026-10-01T00:00:00.000Z",
  retention = "2026-10-31T00:00:00.000Z";
const materials = ids.map((id, i) => ({
  materialVersionId: id,
  displayName: `Synthetic archive ${i + 1}`,
  revision: randomUUID(),
  state: "withdrawn",
  receiptIds: [randomUUID()],
  withdrawnAt: stamp,
  retentionUntil: retention,
  canRestore: true,
  permanentCleanupRequiresConfirmation: true,
}));
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {MaterialLifecyclePanel} from './app/materials/MaterialLifecyclePanel';const principal={kind:'account',accountId:'${account}',dataOwner:'${account}',username:'synthetic',role:'user',grantRevision:'fixture',capabilities:['own:uploads:write']};createRoot(document.querySelector('#root')).render(<MaterialLifecyclePanel principal={principal} csrfToken='fixture' onChange={()=>{}} onReconciled={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true}/>);`,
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
const requests = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname === "/api/local/v2/materials/trash") {
    requests.push(url.search);
    const after = url.searchParams.get("afterId");
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify(
        after
          ? {
              contractVersion: "unnc-stage2-v1",
              materials: materials.slice(20),
              nextCursor: null,
            }
          : {
              contractVersion: "unnc-stage2-v1",
              materials: materials.slice(0, 20),
              nextCursor: { withdrawnAt: stamp, materialVersionId: ids[19] },
            },
      ),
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
  await page.getByText(/已加载 20 份/).waitFor();
  await page.getByRole("button", { name: "加载更多资料" }).click();
  await page.getByText(/共 21 份/).waitFor();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.getByText(/Synthetic archive 21/).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(new URLSearchParams(requests[1]).get("afterId"), ids[19]);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
