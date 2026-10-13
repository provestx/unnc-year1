// Targeted audit reproduction: actual isolated D1/public router + client queue.
// Synthetic identities, input/model/storage only; no browser or live resources.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  stage4Fixture,
  ALICE,
} from "../../../tests/fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../../..");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const sourcePaths = [
  "lib/materials/lifecycle-client.ts",
  "app/materials/MaterialLifecyclePanel.tsx",
  "app/stage2-workspace.tsx",
  "cloud/materials/lifecycle.ts",
  "cloud/stage2-router.ts",
  "tests/fixtures/stage4-runtime-fixture.mjs",
  "package-lock.json",
];
console.log(
  "AUDIT_PROVENANCE " +
    JSON.stringify({
      head: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: app,
        encoding: "utf8",
      }).trim(),
      status: execFileSync("git", ["status", "--porcelain"], {
        cwd: app,
        encoding: "utf8",
      }).trim(),
      node: process.version,
      sources: Object.fromEntries(
        sourcePaths.map((p) => [
          p,
          createHash("sha256")
            .update(fs.readFileSync(app + "/" + p))
            .digest("hex"),
        ]),
      ),
    }),
);

test(
  "audit reproduction: definitive stale-version 409 retains rejected operation and blocks all materials",
  { timeout: 60000 },
  async (t) => {
    const f = await stage4Fixture(t, { runtime: "D1", modelMode: "synthetic" });
    const temp = fs.mkdtempSync(
      path.join(os.tmpdir(), "unnc-stage6-flow-lifecycle-"),
    );
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    await build({
      entryPoints: [app + "/lib/materials/lifecycle-client.ts"],
      outfile: temp + "/client.mjs",
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const { createMaterialLifecycleClient, MaterialLifecycleMutationQueue } =
      await import(pathToFileURL(temp + "/client.mjs"));
    const staged = await f.upload(ALICE);
    const confirm = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(staged),
    });
    assert.equal(confirm.status, 200);
    const saved = await confirm.json();
    const version = saved.materialVersionId;
    const active = await f.call(
      ALICE,
      "/materials/lifecycle?materialVersionId=" + version,
    );
    assert.equal(active.status, 200);
    const before = (await active.json()).lifecycle;
    assert.equal(before.state, "active");
    const winnerId = crypto.randomUUID();
    const winner = await f.call(ALICE, "/materials/withdraw", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: winnerId,
        materialVersionId: version,
        expectedRevision: before.revision,
      },
    });
    assert.equal(winner.status, 200);
    const winnerReceipt = await winner.json();
    assert.equal(winnerReceipt.material.state, "withdrawn");
    const bodies = [],
      statuses = [];
    let reads = 0;
    const client = createMaterialLifecycleClient({
      accountId: ALICE,
      csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
      signal: new AbortController().signal,
      fetch: async (url, init) => {
        if (init.method === "POST") bodies.push(init.body);
        else reads++;
        const response = await f.api.cloudRequest(
          await f.request(ALICE, url, {
            method: init.method ?? "GET",
            ...(init.body ? { input: JSON.parse(init.body) } : {}),
            headers: init.headers ?? {},
          }),
          f.env,
        );
        statuses.push(response.status);
        return response;
      },
    });
    const queue = new MaterialLifecycleMutationQueue(client);
    const conflict = (error) => error.code === "REVISION_CONFLICT";
    await assert.rejects(
      queue.perform("withdraw", {
        materialVersionId: version,
        expectedRevision: before.revision,
      }),
      conflict,
    );
    assert.equal(queue.hasPending, true);
    for (let i = 0; i < 2; i++) await assert.rejects(queue.retry(), conflict);
    const pendingId = JSON.parse(bodies[0]).operationId;
    assert.deepEqual(statuses, [409, 409, 409]);
    assert.equal(new Set(bodies).size, 1);
    assert.equal(reads, 0);
    assert.throws(
      () =>
        queue.perform("restore", {
          materialVersionId: version,
          expectedRevision: winnerReceipt.material.revision,
        }),
      (error) => error.code === "PENDING_OPERATION",
    );
    assert.throws(
      () =>
        queue.perform("withdraw", {
          materialVersionId: crypto.randomUUID(),
          expectedRevision: null,
        }),
      (error) => error.code === "PENDING_OPERATION",
    );
    const operations = await f.DB.prepare(
      "SELECT operation_id FROM material_lifecycle_operations WHERE owner_id=? AND version_id=?",
    )
      .bind(ALICE, version)
      .all();
    assert.equal(operations.results.length, 1);
    assert.equal(operations.results[0].operation_id, winnerId);
    assert.equal(
      operations.results.some((r) => r.operation_id === pendingId),
      false,
    );
    const latestResponse = await f.call(
      ALICE,
      "/materials/lifecycle?materialVersionId=" + version,
    );
    assert.equal(latestResponse.status, 200);
    const latest = (await latestResponse.json()).lifecycle;
    assert.equal(latest.state, "withdrawn");
    assert.equal(latest.revision, winnerReceipt.material.revision);
    console.log(
      "AUDIT_REPRODUCED " +
        JSON.stringify({
          runtime:
            "actual isolated Miniflare D1 + public HTTP Request/Response router + bundled real client",
          version,
          winnerId,
          pendingId,
          statuses,
          identicalRetries: new Set(bodies).size === 1,
          pendingCommitted: false,
          queuePending: queue.hasPending,
          readbackRequests: reads,
          otherMaterialsBlocked: true,
          latestState: latest.state,
          browserExecuted: false,
          syntheticModelCalls: f.sendCount,
        }),
    );
  },
);
