import test from "node:test";
import assert from "node:assert/strict";
import { dispatchRelease } from "../scripts/release-dispatch.mjs";
const sha = "a".repeat(40);
const run = {
  display_title: `code ${sha} reopen=false`,
  id: 101,
  run_attempt: 1,
  head_sha: sha,
  head_branch: "main",
  event: "workflow_dispatch",
  path: ".github/workflows/publish-site.yml",
  status: "queued",
};
function fixture({
  error,
  lookupError,
  existing = [],
  matches = [run],
  status = "queued",
  conclusion = null,
} = {}) {
  const calls = [];
  let posted = false;
  return {
    calls,
    api: async (route, body) => {
      calls.push({ route, body });
      if (route === "user") return { value: { id: 1, login: "synthetic" } };
      if (route === "git/ref/heads/main") return { value: { object: { sha } } };
      if (route === "actions/workflows/publish-site.yml")
        return { value: { path: run.path, state: "active" } };
      if (route.endsWith("/dispatches")) {
        posted = true;
        return error ? { error } : { value: null };
      }
      if (route.includes("/runs?"))
        return posted && lookupError
          ? { error: lookupError }
          : {
              value: {
                workflow_runs: posted
                  ? matches.map((v) => ({ ...v, status, conclusion }))
                  : existing,
              },
            };
      throw Error(route);
    },
  };
}
test("single existing gh channel checks main and reads exact run after one dispatch", async () => {
  const f = fixture();
  const result = await dispatchRelease({
    expectedSha: sha,
    api: f.api,
    wait: async () => {},
  });
  assert.equal(result.status, "queued");
  assert.equal(result.runId, 101);
  assert.equal(result.expectedSha, sha);
  assert.equal(f.calls.filter((c) => c.body).length, 1);
  assert.deepEqual(f.calls.find((c) => c.body).body, {
    ref: "main",
    inputs: {
      expected_sha: sha,
      release_kind: "code",
      reopen_after_verification: "false",
    },
  });
});
test("lost dispatch response reconciles created run without sending again", async () => {
  const f = fixture({ error: "request_uncertain", status: "in_progress" });
  const result = await dispatchRelease({
    expectedSha: sha,
    api: f.api,
    wait: async () => {},
  });
  assert.equal(result.status, "run_created");
  assert.equal(result.reconciled, true);
  assert.equal(f.calls.filter((c) => c.body).length, 1);
});
test("unresolved outcome, missing readbacks and ambiguous runs never redispatch", async () => {
  for (const config of [
    { error: "request_uncertain", matches: [] },
    { matches: [] },
    { matches: [run, { ...run, id: 102 }] },
    { lookupError: "request_uncertain" },
  ]) {
    const f = fixture(config),
      result = await dispatchRelease({
        expectedSha: sha,
        api: f.api,
        wait: async () => {},
      });
    assert.equal(result.status, "request_uncertain");
    assert.equal(f.calls.filter((c) => c.body).length, 1);
  }
});
test("auth invalid, unsupported channel, queued, created and execution failed are distinct", async () => {
  for (const error of ["authentication_invalid", "channel_unsupported"]) {
    const f = fixture({ error });
    const result = await dispatchRelease({ expectedSha: sha, api: f.api });
    assert.equal(result.status, error);
    assert.equal(f.calls.at(-1).route.endsWith("/dispatches"), true);
  }
  for (const [status, conclusion, expected] of [
    ["queued", null, "queued"],
    ["in_progress", null, "run_created"],
    ["completed", "failure", "execution_failed"],
  ]) {
    const f = fixture({ status, conclusion });
    assert.equal(
      (await dispatchRelease({ expectedSha: sha, api: f.api })).status,
      expected,
    );
  }
});
test("existing active same candidate is read back without a duplicate request", async () => {
  const f = fixture({ existing: [run] });
  assert.equal(
    (await dispatchRelease({ expectedSha: sha, api: f.api })).runId,
    101,
  );
  assert.equal(
    f.calls.some((c) => c.body),
    false,
  );
});
test("invalid SHA, stale main, inaccessible channel and incomplete run list stop before dispatch", async () => {
  await assert.rejects(
    dispatchRelease({ expectedSha: "bad", api: () => assert.fail("No API") }),
    /Exact expected SHA/,
  );
  for (const [route, value, error, expected] of [
    [
      "git/ref/heads/main",
      { object: { sha: "b".repeat(40) } },
      null,
      "source_changed",
    ],
    [
      "git/ref/heads/main",
      null,
      "authentication_invalid",
      "authentication_invalid",
    ],
    [
      "actions/workflows/publish-site.yml",
      { path: run.path, state: "disabled_manually" },
      null,
      "channel_unsupported",
    ],
  ]) {
    const f = fixture();
    const result = await dispatchRelease({
      expectedSha: sha,
      api: (r, b) => (r === route ? { value, error } : f.api(r, b)),
    });
    assert.equal(result.status, expected);
    assert.equal(
      f.calls.some((c) => c.body),
      false,
    );
  }
  const f = fixture({ existing: Array(100).fill(run) });
  assert.equal(
    (await dispatchRelease({ expectedSha: sha, api: f.api })).status,
    "request_uncertain",
  );
  assert.equal(
    f.calls.some((c) => c.body),
    false,
  );
});

test("preflight and a different maintenance option cannot masquerade as this code dispatch", async () => {
  for (const display_title of [
    `personal-preflight ${sha} reopen=false`,
    `code ${sha} reopen=true`,
  ]) {
    const f = fixture({ existing: [{ ...run, display_title }] });
    const result = await dispatchRelease({ expectedSha: sha, api: f.api });
    assert.equal(result.runId, 101);
    assert.equal(result.reconciled, false);
    assert.equal(f.calls.filter((c) => c.body).length, 1);
  }
});

test("a previous completed exact operation is reconciled without a new dispatch", async () => {
  for (const conclusion of ["success", "failure", "cancelled"]) {
    const f = fixture({
      existing: [{ ...run, status: "completed", conclusion }],
    });
    const result = await dispatchRelease({ expectedSha: sha, api: f.api });
    assert.equal(result.reconciled, true);
    assert.equal(result.conclusion, conclusion);
    assert.equal(
      f.calls.some((c) => c.body),
      false,
    );
  }
});
