import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const appDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
);

async function loadClient(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-large-client-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outfile = path.join(dir, "client.mjs");
  await esbuild.build({
    stdin: {
      contents:
        'export { stageLargeUpload, hashLargeUploadFile } from "./lib/intake/large-upload-client.ts";',
      resolveDir: appDir,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
  });
  return import(pathToFileURL(outfile).href);
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

test("stageLargeUpload automatically resumes a transient 503 unknown part and retries transient large-finish", async (t) => {
  const { stageLargeUpload, hashLargeUploadFile } = await loadClient(t);
  const bytes = new Uint8Array(6 * 1024 * 1024); // 2 parts (5 MiB + 1 MiB)
  bytes.fill(65);
  const file = new File([bytes], "lecture-large.pdf", {
    type: "application/pdf",
  });
  const opId = crypto.randomUUID();
  const courseId = crypto.randomUUID();
  const sha = await hashLargeUploadFile(file, new AbortController().signal);
  const base = {
    contractVersion: "unnc-stage2-v1",
    operationId: opId,
    revision: crypto.randomUUID(),
    byteLength: file.size,
    originalSha256: sha,
    totalParts: 2,
    filename: file.name,
    courseId,
    generateExercises: true,
    reviewBeforeArchive: false,
  };

  let state = "uploading";
  let completedParts = 0;
  let part1Calls = 0;
  let finishCalls = 0;

  const mockFetch = async (url, init) => {
    const pathname = String(url);
    if (pathname.endsWith("/large-start")) {
      return json({ ...base, state, completedParts });
    }
    if (pathname.includes("/large-status?")) {
      return json({ ...base, state, completedParts });
    }
    if (pathname.endsWith("/large-part")) {
      const partNo = Number(init.headers["X-Upload-Part-Number"]);
      if (partNo === 1) {
        part1Calls += 1;
        if (part1Calls === 1) {
          state = "unknown";
          return json({ error: "transient" }, 503);
        }
        state = "uploading";
        completedParts = 1;
        return json({ ...base, state, completedParts });
      }
      completedParts = 2;
      state = "uploading";
      return json({ ...base, state, completedParts });
    }
    if (pathname.endsWith("/large-finish")) {
      finishCalls += 1;
      if (finishCalls === 1) {
        state = "unknown";
        return json({ error: "verify timeout" }, 503);
      }
      state = "verified";
      return json({ ...base, state, completedParts });
    }
    throw new Error(`unexpected url ${pathname}`);
  };

  const result = await stageLargeUpload(file, {
    operationId: opId,
    courseId,
    generateExercises: true,
    reviewBeforeArchive: false,
    csrfToken: "test-csrf",
    signal: new AbortController().signal,
    fetch: mockFetch,
  });

  assert.equal(result.state, "verified");
  assert.equal(result.completedParts, 2);
  assert.equal(part1Calls, 2);
  assert.equal(finishCalls, 2);
});

test("stageLargeUpload does not silently retry when restartRequired is true", async (t) => {
  const { stageLargeUpload, hashLargeUploadFile } = await loadClient(t);
  const bytes = new Uint8Array(6 * 1024 * 1024);
  bytes.fill(66);
  const file = new File([bytes], "restart-required.pdf", {
    type: "application/pdf",
  });
  const opId = crypto.randomUUID();
  const courseId = crypto.randomUUID();
  const sha = await hashLargeUploadFile(file, new AbortController().signal);
  const base = {
    contractVersion: "unnc-stage2-v1",
    operationId: opId,
    revision: crypto.randomUUID(),
    byteLength: file.size,
    originalSha256: sha,
    totalParts: 2,
    filename: file.name,
    courseId,
    generateExercises: true,
    reviewBeforeArchive: false,
  };

  let partCalls = 0;
  const mockFetch = async (url) => {
    const pathname = String(url);
    if (pathname.endsWith("/large-start")) {
      return json({ ...base, state: "uploading", completedParts: 0 });
    }
    if (pathname.endsWith("/large-part")) {
      partCalls += 1;
      return json({ error: "broken" }, 503);
    }
    if (pathname.includes("/large-status?")) {
      return json({
        ...base,
        state: "unknown",
        restartRequired: true,
        completedParts: 0,
      });
    }
    throw new Error(`unexpected url ${pathname}`);
  };

  const result = await stageLargeUpload(file, {
    operationId: opId,
    courseId,
    generateExercises: true,
    reviewBeforeArchive: false,
    csrfToken: "test-csrf",
    signal: new AbortController().signal,
    fetch: mockFetch,
  });

  assert.equal(result.state, "unknown");
  assert.equal(result.restartRequired, true);
  assert.equal(partCalls, 1);
});
