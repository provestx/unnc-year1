import test from "node:test";
import assert from "node:assert/strict";
import { readLargeReleaseState } from "../scripts/read-large-release-state.mjs";

test("reads only fixed release metadata and does not expose other fields", async () => {
  const id = "227e2285-b8f4-44b3-8a39-8c391120c3c8";
  const query = async (sql) => {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|ALTER)\b/i);
    return {
      results: [
        {
          phase: "range-closed-uploaded",
          source_sha: "a".repeat(40),
          active_version: id,
          candidate_version: null,
          run_id: "123",
          fence_count: 0,
          secret: "not-output",
        },
      ],
    };
  };
  const read = async (route, options) => {
    assert.match(route, /\/deployments$/);
    assert.equal(options, undefined);
    return {
      deployments: [
        {
          versions: [{ version_id: id, percentage: 100, secret: "not-output" }],
        },
      ],
    };
  };
  const result = await readLargeReleaseState({ query, read });
  assert.equal(result.checkpoint.phase, "range-closed-uploaded");
  assert.equal(JSON.stringify(result).includes("not-output"), false);
  await assert.rejects(
    readLargeReleaseState({ query: async () => ({ results: [] }), read }),
  );
  await assert.rejects(
    readLargeReleaseState({
      query,
      read: async () => ({
        deployments: [
          { versions: [{ version_id: "invalid", percentage: 100 }] },
        ],
      }),
    }),
  );
});

test("inspects the uploaded candidate with GETs and reports fixed booleans", async () => {
  const active = "227e2285-b8f4-44b3-8a39-8c391120c3c8";
  const candidate = "4cd1d850-c3a7-41d3-b901-44d0a1baa8b0";
  const query = async () => ({
    results: [
      {
        phase: "range-closed-uploaded",
        source_sha: "a".repeat(40),
        active_version: active,
        candidate_version: candidate,
        run_id: "123",
        fence_count: 0,
      },
    ],
  });
  const read = async (route, options) => {
    assert.equal(options, undefined);
    if (route.endsWith("/deployments"))
      return {
        deployments: [{ versions: [{ version_id: active, percentage: 100 }] }],
      };
    assert.ok(route.endsWith(active) || route.endsWith(candidate));
    return {};
  };
  const result = await readLargeReleaseState({ query, read });
  assert.deepEqual(result.candidate_checks, {
    closed_bindings_valid: false,
    retained_configuration_matches: false,
  });
});
