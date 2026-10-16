// Targeted loopback startup/error/cleanup and guarded shell proof only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { startStage2Preview } from "../scripts/stage2-preview.mjs";
import { ALICE } from "./fixtures/stage6-runtime-fixture.mjs";

const temporaryPreviews = () =>
  fs
    .readdirSync("/tmp")
    .filter((name) => name.startsWith("unnc-stage2-preview-"))
    .sort();

test("stage6 preview rejects invalid configuration and an occupied port without leaving temporary resources", async (t) => {
  const before = temporaryPreviews();
  for (const options of [
    { port: -1 },
    { port: 65536 },
    { port: 1.5 },
    { port: "5175" },
    { runtime: "remote" },
    { mode: "approved_live" },
    { expectedSourceRevision: "../../main" },
    { expectedSourceRevision: "0".repeat(40) },
  ])
    await assert.rejects(startStage2Preview(options));
  const occupied = http.createServer((_req, res) =>
    res.end("synthetic occupied"),
  );
  await new Promise((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  await assert.rejects(
    startStage2Preview({ port: occupied.address().port, maintenance: true }),
    (error) => error.code === "EADDRINUSE",
  );
  assert.deepEqual(temporaryPreviews(), before);
});

test(
  "stage6 preview boots actual D1 with maintenance before runtime and guards shell without minting a closed cookie",
  { timeout: 60000 },
  async (t) => {
    const preview = await startStage2Preview({
      maintenance: true,
      runtime: "D1",
      mode: "disabled",
    });
    t.after(() => preview.close());
    assert.equal(new URL(preview.origin).hostname, "127.0.0.1");
    assert.deepEqual(
      {
        runtime: preview.metadata.runtime,
        mode: preview.metadata.mode,
        learning: preview.metadata.learning,
        lifecycle: preview.metadata.lifecycle,
        maintenance: preview.metadata.maintenance,
        early: preview.metadata.maintenanceBoundBeforeRuntime,
        paid: preview.metadata.credentialsOrPaidCalls,
      },
      {
        runtime: "D1",
        mode: "disabled",
        learning: true,
        lifecycle: true,
        maintenance: true,
        early: true,
        paid: false,
      },
    );
    assert.equal(
      preview.metadata.sourceRevision,
      execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    );
    const f = preview.fixture;
    const snapshot = await f.api.maintenanceSnapshot(f.DB);
    assert.deepEqual(snapshot, f.bootstrapSnapshot);
    const first = await fetch(preview.origin);
    assert.equal(first.status, 200);
    assert.match(await first.text(), /1\.1 开发候选 · 未发布/);
    assert.match(first.headers.get("cache-control"), /private.*no-store/);
    await f.close();
    for (const pathname of ["/", "/demo/as?actor=bob"]) {
      const closed = await fetch(preview.origin + pathname, {
        redirect: "manual",
      });
      assert.equal(closed.status, 503);
      assert.equal(closed.headers.get("set-cookie"), null);
      assert.match(closed.headers.get("cache-control"), /private.*no-store/);
      assert.match(await closed.text(), /维护/);
    }
    const staticAsset = await fetch(preview.origin + "/harness.js");
    assert.equal(staticAsset.status, 200);
    assert.equal(staticAsset.headers.get("set-cookie"), null);
    await staticAsset.arrayBuffer();
    const me = await fetch(preview.origin + "/api/local/v2/me", {
      headers: { Cookie: "workbench-local=" + f.tokens.get(ALICE) },
    });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).accountId, ALICE);
    await f.open();
    const reopened = await fetch(preview.origin);
    assert.equal(reopened.status, 200);
    await reopened.text();
    assert.equal(f.sendCount, 0);
    assert.deepEqual(preview.failures, []);
    await preview.close();
    await preview.close();
    await assert.rejects(fetch(preview.origin));
  },
);
