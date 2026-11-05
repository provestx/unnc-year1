import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  createRangeCandidateRequest,
  createStagedWriteRouteAssertion,
} from "../scripts/range-candidate-request.mjs";

test("large upload uses candidate transport and archived OCR also accepts injected transport", async (t) => {
  const app = path.resolve(import.meta.dirname, ".."),
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-client-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const outfile = path.join(dir, "api.mjs");
  await build({
    stdin: {
      contents:
        'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";export {archivedOcrStatus} from "./lib/materials/archived-ocr-client.ts";',
      resolveDir: app,
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { stageLargeUpload, archivedOcrStatus } = await import(
    pathToFileURL(outfile)
  );
  const candidateVersionId = "11111111-1111-4111-8111-111111111111",
    sourceSha = "a".repeat(40),
    operationId = randomUUID(),
    courseId = randomUUID();
  const bytes = Uint8Array.of(1, 2, 3),
    file = new File([bytes], "synthetic.pdf");
  const sha = createHash("sha256").update(bytes).digest("hex");
  let checks = 0,
    writes = 0;
  const send = createRangeCandidateRequest({
    candidateVersionId,
    sourceSha,
    origin: "https://synthetic.invalid",
    assertWriteRoute: createStagedWriteRouteAssertion({
      sourceSha,
      candidateVersionId,
      activeVersionId: "22222222-2222-4222-8222-222222222222",
      async assertLease() {},
      async readStaged() {
        checks++;
        const version = (enabled) => ({
          annotations: { "workers/message": `UNNC Study 1.1 ${sourceSha}` },
          resources: {
            bindings: [
              { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
              { name: "RANGE_BROWSER", type: "browser" },
              {
                name: "LARGE_RANGE_UPLOADS_ENABLED",
                type: "plain_text",
                text: enabled ? "true" : "false",
              },
            ],
          },
        });
        return {
          active: {
            id: "22222222-2222-4222-8222-222222222222",
            version: version(false),
          },
          candidate: { id: candidateVersionId, version: version(true) },
        };
      },
    }),
    async request(url, init) {
      const headers = {
        "X-Workbench-Worker-Version": candidateVersionId,
        "X-Workbench-Commit": sourceSha,
        "Content-Type": "application/json",
      };
      if (url.pathname.endsWith("/api/public/app-version"))
        return Response.json({ commit: sourceSha }, { headers });
      if (url.pathname.endsWith("/intake/large-start")) {
        writes++;
        assert.equal(init.method, "POST");
        return Response.json(
          {
            contractVersion: "unnc-stage2-v1",
            operationId,
            revision: randomUUID(),
            state: "verified",
            byteLength: 3,
            originalSha256: sha,
            completedParts: 1,
            totalParts: 1,
            filename: file.name,
            courseId,
            generateExercises: false,
            reviewBeforeArchive: true,
          },
          { headers },
        );
      }
      assert.fail("Unexpected network request");
    },
  });
  const fetcher = (url, init) => {
    assert.equal(typeof url, "string");
    return send(url, init);
  };
  const result = await stageLargeUpload(file, {
    operationId,
    courseId,
    generateExercises: false,
    reviewBeforeArchive: true,
    csrfToken: "synthetic",
    signal: new AbortController().signal,
    fetch: fetcher,
  });
  assert.equal(result.state, "verified");
  assert.equal(writes, 1);
  assert.equal(checks, 1);
  let archivedCalls = 0;
  await assert.rejects(
    archivedOcrStatus({
      materialVersionId: randomUUID(),
      csrfToken: "synthetic",
      signal: new AbortController().signal,
      fetch: async (url) => {
        archivedCalls++;
        assert.match(url, /archived-ocr/);
        return Response.json(
          { error: { code: "UNAVAILABLE" } },
          { status: 503 },
        );
      },
    }),
  );
  assert.equal(archivedCalls, 1);
});
