import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("browser-generated 100 MB fixture is a mixed two-page PDF", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-runtime-pdf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const req = createRequire(path.resolve("package.json"));
  const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const file = path.join(dir, "entry.mjs");
  await build({
    entryPoints: ["lib/intake/range-runtime-acceptance.ts"],
    outfile: file,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { syntheticMixedPdf } = await import(pathToFileURL(file));
  const source = syntheticMixedPdf();
  assert.equal(source.size, 100_000_000);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(await source.arrayBuffer()),
    disableFontFace: true,
  });
  const document = await task.promise;
  assert.equal(document.numPages, 2);
  assert.match(
    (await (await document.getPage(1)).getTextContent()).items
      .map((item) => item.str ?? "")
      .join(" "),
    /Synthetic source text/,
  );
  assert.ok(
    (await (await document.getPage(2)).getOperatorList()).fnArray.includes(
      pdfjs.OPS.paintImageXObject,
    ),
  );
  await task.destroy();
});
test("failed owner session returns only a fixed stage and status", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {startRuntimeAcceptance} from "./lib/intake/range-runtime-acceptance.ts";',
  });
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, "location"),
    oldFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "location", {
    value: { origin: "https://unncstudy.online" },
    configurable: true,
  });
  globalThis.fetch = async () =>
    new Response("synthetic private response", { status: 403 });
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldLocation) Object.defineProperty(globalThis, "location", oldLocation);
    else delete globalThis.location;
  });
  const id = "11111111-1111-4111-8111-111111111111";
  const control = api.startRuntimeAcceptance({
    sourceSha: "a".repeat(40),
    candidateVersionId: id,
    runId: "1",
    leaseOwner: "release:1",
    operationId: id,
    accountId: id,
    courseId: id,
  });
  for (let i = 0; i < 20 && control.status().state !== "failed"; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const result = control.status();
  assert.equal(result.state, "failed");
  assert.deepEqual(result.diagnostic, { stage: "session", status: 403 });
  assert.doesNotMatch(JSON.stringify(result), /synthetic private response/);
});
test("the original upload failure survives the read-only status fallback", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {startRuntimeAcceptance} from "./lib/intake/range-runtime-acceptance.ts";',
  });
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, "location"),
    oldFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "location", {
    value: { origin: "https://unncstudy.online" },
    configurable: true,
  });
  const id = "11111111-1111-4111-8111-111111111111",
    sha = "a".repeat(40);
  globalThis.fetch = async (url) => {
    if (url === "/auth/me")
      return Response.json({
        account: { id, username: "provest", role: "user" },
        csrfToken: "synthetic-csrf",
      });
    const headers = {
      "X-Workbench-Worker-Version": id,
      "X-Workbench-Commit": sha,
    };
    if (String(url).includes("/api/public/app-version"))
      return Response.json({ commit: sha }, { headers });
    if (String(url).includes("/large-start"))
      return Response.json({ error: "private body" }, { status: 413, headers });
    if (String(url).includes("/large-status"))
      return Response.json({ error: "not found" }, { status: 404, headers });
    throw Error("unexpected");
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldLocation) Object.defineProperty(globalThis, "location", oldLocation);
    else delete globalThis.location;
  });
  const control = api.startRuntimeAcceptance({
    sourceSha: sha,
    candidateVersionId: id,
    runId: "1",
    leaseOwner: "release:1",
    operationId: id,
    accountId: id,
    courseId: id,
  });
  for (let i = 0; i < 1000; i++) {
    const state = control.status();
    if (state.state === "waiting") control.permit(state.sequence);
    if (state.state === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const result = control.status();
  assert.equal(result.state, "failed");
  assert.deepEqual(result.diagnostic, { stage: "upload", status: 413 });
  assert.doesNotMatch(JSON.stringify(result), /private body|synthetic-csrf/);
});

test("failed first part remains visible after a successful zero-progress status read", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {startRuntimeAcceptance} from "./lib/intake/range-runtime-acceptance.ts";',
  });
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, "location"),
    oldFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "location", {
    value: { origin: "https://unncstudy.online" },
    configurable: true,
  });
  const id = "11111111-1111-4111-8111-111111111111",
    sha = "a".repeat(40);
  let progress;
  globalThis.fetch = async (url, init = {}) => {
    if (url === "/auth/me")
      return Response.json({
        account: { id, username: "provest", role: "user" },
        csrfToken: "synthetic-csrf",
      });
    const headers = {
      "X-Workbench-Worker-Version": id,
      "X-Workbench-Commit": sha,
    };
    if (String(url).includes("/api/public/app-version"))
      return Response.json({ commit: sha }, { headers });
    if (String(url).includes("/large-start")) {
      const input = JSON.parse(init.body);
      progress = {
        ...input,
        revision: id,
        state: "uploading",
        completedParts: 0,
        totalParts: 20,
      };
      return Response.json(progress, { headers });
    }
    if (String(url).includes("/large-part"))
      return Response.json({ error: "private body" }, { status: 503, headers });
    if (String(url).includes("/large-status"))
      return Response.json(progress, { headers });
    throw Error("unexpected");
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldLocation) Object.defineProperty(globalThis, "location", oldLocation);
    else delete globalThis.location;
  });
  const control = api.startRuntimeAcceptance({
    sourceSha: sha,
    candidateVersionId: id,
    runId: "1",
    leaseOwner: "release:1",
    operationId: id,
    accountId: id,
    courseId: id,
  });
  for (let i = 0; i < 1500; i++) {
    const state = control.status();
    if (state.state === "waiting") control.permit(state.sequence);
    if (state.state === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const result = control.status();
  assert.equal(result.state, "failed");
  assert.deepEqual(result.diagnostic, { stage: "upload", status: 503 });
  assert.doesNotMatch(JSON.stringify(result), /private body|synthetic-csrf/);
});
