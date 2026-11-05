import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const candidateId = "11111111-1111-4111-8111-111111111111",
  sourceSha = "a".repeat(40);
const handoff = {
  candidateId,
  sourceSha,
  backupSha256: "b".repeat(64),
  artifactId: "42",
  runId: "43",
  leaseOwner: "release:43",
};
test("owner can enter cutover handoff and submit once in a browser", async (t) => {
  const require = createRequire(import.meta.url),
    { build } = createRequire(require.resolve("wrangler/package.json"))(
      "esbuild",
    );
  const script = (
    await build({
      stdin: {
        contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {OwnerDispatchCutover} from './app/account/owner-dispatch-cutover.tsx'; createRoot(document.getElementById('root')).render(<OwnerDispatchCutover csrfToken="synthetic-csrf"/>);`,
        resolveDir: process.cwd(),
        loader: "tsx",
      },
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      write: false,
    })
  ).outputFiles[0].text;
  const executablePath = [
    process.env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    chromium.executablePath(),
  ].find((path) => path && existsSync(path));
  if (!executablePath) return t.skip("Chromium is not installed");
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.evaluate(
    ({ candidateId, sourceSha }) => {
      globalThis.fetch = async (url, init) => {
        globalThis.__cutoverCalls = (globalThis.__cutoverCalls ?? 0) + 1;
        globalThis.__cutoverRequest = {
          url,
          version: init.headers["Cloudflare-Workers-Version-Overrides"],
          method: init.method,
        };
        return Response.json(
          { installed: true, versionId: candidateId },
          {
            headers: {
              "X-Workbench-Worker-Version": candidateId,
              "X-Workbench-Commit": sourceSha,
            },
          },
        );
      };
    },
    { candidateId, sourceSha },
  );
  await page.addScriptTag({ content: script });
  await page
    .getByLabel("切换信息")
    .fill(JSON.stringify({ event: "scan-cutover-await-owner", handoff }));
  await page.getByRole("button", { name: "确认扫描切换" }).click();
  await page.getByText("扫描切换已确认，发布任务将继续。").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "确认扫描切换" }).isDisabled(),
    true,
  );
  const observed = await page.evaluate(() => ({
    calls: globalThis.__cutoverCalls,
    request: globalThis.__cutoverRequest,
  }));
  assert.deepEqual(observed, {
    calls: 1,
    request: {
      url: "/api/local/v2/admin/dispatch-cutover",
      version: `unncstudy-workbench="${candidateId}"`,
      method: "POST",
    },
  });
});
