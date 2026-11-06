import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { verifyRangeCandidateAcceptance } from "../scripts/range-candidate-acceptance.mjs";

test("actual acceptance requires a registered session before reading or sending anything", async () => {
  let calls = 0;
  await assert.rejects(
    verifyRangeCandidateAcceptance({
      env: {},
      assertLease: async () => {
        calls++;
      },
    }),
    /Registered smoke session/,
  );
  assert.equal(calls, 0);
});

test("acceptance only returns proof after 90 MB archive and identical original readback", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-acceptance-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const require = createRequire(path.resolve("package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const outfile = path.join(dir, "accept.mjs");
  await build({
    entryPoints: ["lib/intake/range-candidate-acceptance.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
  });
  const { acceptRangeCandidate } = await import(pathToFileURL(outfile));
  const file = new File([new Uint8Array(90_000_000)], "synthetic.pdf", {
    type: "application/pdf",
  });
  const operationId = randomUUID(),
    accountId = randomUUID(),
    courseId = randomUUID(),
    intakeId = randomUUID(),
    originalId = randomUUID(),
    materialVersionId = randomUUID(),
    receiptId = randomUUID();
  let digest,
    completedParts = 0,
    committed = false,
    retrieved = false,
    corrupt = false;
  const calls = [];
  const revision = randomUUID();
  const progress = (state) => ({
    contractVersion: "unnc-stage2-v1",
    operationId,
    revision,
    state,
    byteLength: file.size,
    originalSha256: digest,
    completedParts,
    totalParts: 18,
    filename: file.name,
    courseId,
    generateExercises: false,
    reviewBeforeArchive: false,
  });
  const status = () => ({
    contractVersion: "unnc-stage2-v1",
    intakeId,
    revision,
    state: committed ? "committed" : "staged",
    attempt: 0,
    receipt: committed
      ? {
          receiptId,
          intakeId,
          accountId,
          serverSha256: digest,
          byteLength: file.size,
          originalId,
          verifiedAt: new Date().toISOString(),
          materialVersionId: committed ? materialVersionId : null,
          committedAt: committed ? new Date().toISOString() : null,
        }
      : null,
    draft: null,
    failure: null,
    retentionUntil: new Date(Date.now() + 86400000).toISOString(),
  });
  const fetcher = async (url, init = {}) => {
    calls.push([url, init.method ?? "GET"]);
    if (url.includes("large-status?"))
      return Response.json(progress("published"));
    if (url.endsWith("large-start")) {
      digest = JSON.parse(init.body).originalSha256;
      return Response.json(progress("uploading"));
    }
    if (url.endsWith("large-part")) {
      completedParts++;
      return Response.json(progress("uploading"));
    }
    if (url.endsWith("large-finish"))
      return Response.json(progress("verified"));
    if (url.endsWith("large-publish")) return Response.json(status());
    if (url.endsWith("candidate-advance")) {
      assert.deepEqual(JSON.parse(init.body), {
        intakeId,
        operationId,
        runId: "123",
        leaseOwner: "release:123",
      });
      committed = true;
      return Response.json({ intakeId, processed: true });
    }
    if (url.includes("/intake/status?")) return Response.json(status());
    if (url.includes("/materials/preview?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        materialVersionId,
        personalOriginal: { materialVersionId, receiptId, originalId },
      });
    if (url.includes("/materials/original?")) {
      retrieved = true;
      return new Response(
        corrupt
          ? new Blob([new Uint8Array([1]), file.slice(1)]).stream()
          : file.stream(),
        {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(file.size),
          },
        },
      );
    }
    assert.fail(`unexpected candidate path ${url}`);
  };
  const result = await acceptRangeCandidate({
    file,
    operationId,
    runId: "123",
    leaseOwner: "release:123",
    accountId,
    courseId,
    csrfToken: "synthetic",
    signal: new AbortController().signal,
    fetch: fetcher,
  });
  assert.equal(completedParts, 18);
  assert.equal(retrieved, true);
  assert.equal(result.uploadBytes, 90_000_000);
  assert.equal(result.archived, true);
  assert.equal(result.retrieved, true);
  committed = false;
  retrieved = false;
  calls.length = 0;
  const resumed = await acceptRangeCandidate({
    file,
    operationId,
    runId: "123",
    leaseOwner: "release:123",
    accountId,
    courseId,
    resumeIntakeId: intakeId,
    csrfToken: "synthetic",
    signal: new AbortController().signal,
    fetch: fetcher,
  });
  assert.equal(resumed.retrieved, true);
  assert.equal(
    calls.some(
      ([url, method]) =>
        method === "POST" && /large-(start|part|finish|publish)/.test(url),
    ),
    false,
  );
  assert.equal(
    calls.some(([url]) => url.endsWith("candidate-advance")),
    true,
  );
  corrupt = true;
  completedParts = 0;
  committed = false;
  await assert.rejects(
    acceptRangeCandidate({
      file,
      operationId,
      runId: "123",
      leaseOwner: "release:123",
      accountId,
      courseId,
      csrfToken: "synthetic",
      signal: new AbortController().signal,
      fetch: fetcher,
    }),
    /original readback differs/,
  );
});
