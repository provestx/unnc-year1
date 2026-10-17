import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { uploadProcessingSchedule } from "../scripts/upload-processing-schedule.mjs";
const sha = "1".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_SHA: sha,
  RUNNER_TEMP: "/tmp/synthetic-only",
  CLOUDFLARE_API_TOKEN: "PRIVATE_FAKE_TOKEN",
};
const old = ["30,50 14 * * *", "10 15 * * *"],
  minute = "* * * * *";
const publicUrl = "https://unncstudy.online/api/public/app-version";
const cfUrl =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/scripts/unncstudy-workbench/schedules";
const json = (body) => ({ status: 200, ok: true, json: async () => body });
const http = (status) => ({
  status,
  ok: status === 200,
  json() {
    assert.fail("HTTP result body must remain unread");
  },
});
const cronResponse = (crons) =>
  json({
    success: true,
    result: { schedules: crons.map((cron) => ({ cron })) },
  });
function run({
  initial = old,
  readback = [...new Set([...initial, minute])],
  intercept,
} = {}) {
  const calls = [];
  const promise = uploadProcessingSchedule({
    env,
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options });
      assert.equal(options.redirect, "error");
      if (url === publicUrl) assert.equal(options.headers, undefined);
      else assert.equal(url, cfUrl);
      const replacement = await intercept?.(calls.length - 1, options);
      if (replacement) return replacement;
      if (url === publicUrl) return json({ commit: sha });
      if (options.method === "PUT") return http(200);
      return cronResponse(calls.length === 2 ? initial : readback);
    },
  });
  return { calls, promise };
}
test("one PUT preserves every unique old cron and only adds every-minute", async () => {
  const { calls, promise } = run({ initial: [...old, old[0]] });
  const report = await promise;
  assert.equal(report.confirmed, true);
  assert.equal(report.oldCronsPreserved, true);
  assert.equal(report.exactDesiredSet, true);
  assert.equal(report.initialCronCount, 2);
  assert.equal(report.desiredCronCount, 3);
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "PUT", "GET"],
  );
  assert.deepEqual(
    JSON.parse(calls[2].body),
    [...old, minute].map((cron) => ({ cron })),
  );
  assert.equal(calls[2].headers["Content-Type"], "application/json");
  for (const privateValue of [...old, minute, env.CLOUDFLARE_API_TOKEN, sha])
    assert.equal(JSON.stringify(report).includes(privateValue), false);
});
test("already configured is idempotent and read back without PUT", async () => {
  const { calls, promise } = run({ initial: [...old, minute] });
  const report = await promise;
  assert.equal(report.confirmed, true);
  assert.equal(report.alreadyPresent, true);
  assert.equal(report.putOutcome, "not_attempted");
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "GET"],
  );
});
test("runner scope and full SHA failures never request anything", async () => {
  for (const key of Object.keys(env)) {
    const report = await uploadProcessingSchedule({
      env: { ...env, [key]: "" },
      fetchImpl() {
        assert.fail("must not request");
      },
    });
    assert.equal(report.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(report.requestCount, 0);
  }
});
test("wrong deployed version stops before Cloudflare", async () => {
  const { calls, promise } = run({
    intercept: (index) =>
      index === 0 ? json({ commit: "2".repeat(40) }) : null,
  });
  assert.equal((await promise).code, "VERSION_MISMATCH");
  assert.equal(calls.length, 1);
});
test("401/403 at any phase stops without reading errors or fallback", async () => {
  for (const index of [0, 1, 2, 3])
    for (const status of [401, 403]) {
      const { calls, promise } = run({
        intercept: (i) => (i === index ? http(status) : null),
      });
      const report = await promise;
      assert.equal(report.code, "PERMISSION_DENIED");
      assert.equal(report.confirmed, false);
      assert.equal(calls.length, index + 1);
      assert.ok(calls.filter((c) => c.method === "PUT").length <= 1);
    }
});
test("uncertain PUT only reads back and never sends a second PUT", async () => {
  for (const lost of [true, false]) {
    const { calls, promise } = run({
      intercept: (index) => {
        if (index !== 2) return null;
        if (lost) throw new Error("PRIVATE_NETWORK_DETAIL");
        return http(500);
      },
    });
    const report = await promise;
    assert.equal(report.confirmed, true);
    assert.equal(report.putOutcome, "uncertain");
    assert.equal(calls.length, 4);
    assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
    assert.equal(JSON.stringify(report).includes("PRIVATE_"), false);
  }
});
test("missing old cron, extra cron, or unapplied PUT fail without retry", async () => {
  for (const readback of [[minute], [...old, minute, "1 1 * * *"], old]) {
    const { calls, promise } = run({ readback });
    const report = await promise;
    assert.equal(report.code, "READBACK_MISMATCH");
    assert.equal(report.confirmed, false);
    assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
    assert.equal(calls.length, 4);
  }
});
test("workflow gates scheduling after release and keeps the maintenance failure boundary", () => {
  const workflow = fs.readFileSync(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  const release = workflow.indexOf("run: node scripts/release-1-1.mjs\n");
  const schedule = workflow.indexOf(
    "run: node scripts/upload-processing-schedule.mjs",
  );
  assert.ok(release > workflow.indexOf("run: node scripts/release-backup.mjs"));
  assert.ok(schedule > release);
  assert.ok(
    schedule < workflow.indexOf("run: node ../cloud-backup/lease.mjs release"),
  );
  assert.match(
    workflow,
    /if: success\(\) && steps\.release\.outcome == 'success' && steps\.ci\.outputs\.upload-processing-schedule == 'true'/,
  );
  assert.match(
    workflow,
    /if: always\(\) && steps\.ci\.outputs\.upload-processing-schedule == 'true'/,
  );
  assert.match(
    workflow,
    /path: \$\{\{ runner\.temp \}\}\/upload-processing-schedule\/structure\.json/,
  );
  const close = workflow.slice(
    workflow.indexOf("- name: Keep maintenance enabled"),
    workflow.indexOf("- name: Release own study lease"),
  );
  assert.match(close, /RELEASE_UNVALIDATED_TIMEOUT_UI != 'true'/);
  assert.match(
    close,
    /steps\.release\.outcome == 'failure' \|\| steps\.release\.outcome == 'cancelled'/,
  );
  assert.doesNotMatch(close, /upload_schedule\.outcome/);
});
