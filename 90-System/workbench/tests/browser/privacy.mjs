import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startNativeFixture } from "./native-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await startNativeFixture(),
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
const errors = [];
const network = [];
let failed = false;
// Exercise the signed browser session with the same transport as the website.
// CI stalled on private history after the three denied POSTs with either
// transport. Every response must still satisfy its privacy assertion.
async function browserRequest(page, path, method = "GET", body) {
  console.log(JSON.stringify({ event: "privacy-request-start", method, path }));
  const result = await page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        signal: AbortSignal.timeout(15000),
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      console.debug(
        "PRIVACY_RESPONSE " +
          JSON.stringify({
            method,
            path,
            status: response.status,
            contentType: response.headers.get("content-type"),
            contentLength: response.headers.get("content-length"),
          }),
      );
      return { status: response.status, text: await response.text() };
    },
    { path, method, body },
  );
  console.log(
    JSON.stringify({
      event: "privacy-response-complete",
      method,
      path,
      status: result.status,
      bytes: Buffer.byteLength(result.text),
    }),
  );
  return result;
}
try {
  const ctx = await browser.newContext({
      viewport: { width: 375, height: 812 },
    }),
    page = await ctx.newPage();
  // Retain transport metadata only: never cookies, headers, request bodies or
  // private response bodies. This fixture has no production credentials.
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e) =>
    network.push({
      event: "request",
      id: e.requestId,
      method: e.request.method,
      path: new URL(e.request.url).pathname,
      at: e.timestamp,
    }),
  );
  cdp.on("Network.responseReceived", (e) =>
    network.push({
      event: "response",
      id: e.requestId,
      status: e.response.status,
      protocol: e.response.protocol,
      connectionId: e.response.connectionId,
      reused: e.response.connectionReused,
      at: e.timestamp,
    }),
  );
  cdp.on("Network.loadingFailed", (e) =>
    network.push({
      event: "failed",
      id: e.requestId,
      error: e.errorText,
      canceled: e.canceled,
      at: e.timestamp,
    }),
  );
  cdp.on("Network.loadingFinished", (e) =>
    network.push({
      event: "complete",
      id: e.requestId,
      bytes: e.encodedDataLength,
      at: e.timestamp,
    }),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.text().startsWith("PRIVACY_RESPONSE "))
      console.log(message.text());
  });
  await worker.login(page, "native_alice");
  const alice = worker.users.native_alice,
    bob = worker.users.native_bob;
  const response = await browserRequest(page, "/api/local/data"),
    data = JSON.parse(response.text);
  assert.equal(response.status, 200);
  assert.equal(data.account.id, alice.id);
  assert.equal(data.sessions.length, 0);
  assert.equal(
    JSON.stringify(data).includes("ADMIN_PRIVATE_REVISION_MARKER"),
    false,
  );
  assert.equal(JSON.stringify(data).includes(alice.marker), true);
  assert.equal(JSON.stringify(data).includes(bob.marker), false);
  assert.equal("fileAssets" in data, false);
  assert.equal("previewAssets" in data, false);
  const original = "/__private/files/revision.md";
  assert.equal((await browserRequest(page, original)).status, 403);
  const url = "/api/local/file?path=" + encodeURIComponent(alice.files[1].path);
  const download = await browserRequest(page, url),
    body = download.text;
  assert.equal(download.status, 200);
  assert.ok(body.includes("Synthetic revision"));
  assert.ok(body.includes(alice.marker));
  assert.equal(body.includes(bob.marker), false);
  assert.equal(body.includes("ADMIN_PRIVATE_REVISION_MARKER"), false);
  const bobCtx = await browser.newContext(),
    bobPage = await bobCtx.newPage();
  bobPage.on("pageerror", (error) => errors.push(error.message));
  await worker.login(bobPage, "native_bob");
  const bobDataResponse = await browserRequest(bobPage, "/api/local/data"),
    bobData = JSON.parse(bobDataResponse.text);
  assert.equal(bobDataResponse.status, 200);
  assert.equal(bobData.account.id, bob.id);
  assert.equal(JSON.stringify(bobData).includes(alice.marker), false);
  assert.equal(JSON.stringify(bobData).includes(bob.marker), true);
  const bobFile =
      "/api/local/file?path=" + encodeURIComponent(bob.files[1].path),
    bobDownload = await browserRequest(bobPage, bobFile);
  assert.equal(bobDownload.status, 200);
  assert.ok(bobDownload.text.includes(bob.marker));
  assert.equal(bobDownload.text.includes(alice.marker), false);
  const foreignToAlice = await browserRequest(page, bobFile),
    foreignToBob = await browserRequest(bobPage, url);
  assert.equal(foreignToAlice.status, 404);
  assert.equal(foreignToBob.status, 404);
  assert.equal(foreignToAlice.text.includes(bob.marker), false);
  assert.equal(foreignToBob.text.includes(alice.marker), false);
  await page.goto(
    worker.url +
      "/courses?course=CALC&file=" +
      encodeURIComponent(alice.files[1].path),
  );
  await page.getByText("Synthetic revision", { exact: true }).waitFor();
  await page.getByText(alice.marker, { exact: true }).waitFor();
  assert.equal(
    (await page.locator("body").innerText()).includes(
      "ADMIN_PRIVATE_REVISION_MARKER",
    ),
    false,
  );
  assert.equal(
    (await page.locator("body").innerText()).includes(bob.marker),
    false,
  );
  // Diagnose the same private GET before the denied POST sequence as well.
  // Keep the original sequence below; a diagnostic failure is never a pass.
  const firstPrivate = await browserRequest(
    page,
    "/api/local/history/session?id=" + bob.id,
  );
  assert.equal(firstPrivate.status, 404);
  assert.equal(firstPrivate.text.includes(bob.marker), false);
  const repetitions = Number(process.env.PRIVACY_REPEAT || 3);
  assert.ok(
    Number.isSafeInteger(repetitions) &&
      repetitions >= 3 &&
      repetitions <= 1000,
  );
  for (let n = 0; n < repetitions; n++) {
    for (const path of [
      "/api/local/tasks/pull",
      "/api/local/tasks/sync",
      "/api/local/history/archive",
    ])
      assert.equal(
        (await browserRequest(page, path, "POST", { id: "synthetic-only" }))
          .status,
        403,
      );
    assert.equal(
      (await browserRequest(page, "/api/local/history/session?id=" + bob.id))
        .status,
      404,
    );
  }
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  await bobCtx.close();
  await ctx.close();
  console.log(
    JSON.stringify({
      passed: 5,
      isolated: true,
      pageErrors: errors.length,
      checks: [
        "real native account data isolation",
        "private direct asset denied",
        "owned knowledge download and reader",
        "other native account downloads denied in both directions",
        "writes and private detail denied",
      ],
    }),
  );
} catch (error) {
  failed = true;
  const dir = path.join(os.tmpdir(), "unnc-browser-failures");
  fs.mkdirSync(dir, { recursive: true });
  const trace = path.join(dir, path.basename(worker.temp) + "-network.json");
  fs.writeFileSync(trace, JSON.stringify(network, null, 2));
  console.error("Retained isolated network metadata: " + trace);
  await worker.diagnostics();
  throw error;
} finally {
  await browser.close();
  await worker.close({ failed });
}
