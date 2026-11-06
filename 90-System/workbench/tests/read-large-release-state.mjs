import test from "node:test";
import assert from "node:assert/strict";
import { readLargeReleaseState } from "../scripts/read-large-release-state.mjs";

test("reads only fixed release metadata and does not expose other fields", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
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
          fence_trigger_count: 0,
          fence_inventory_count: 0,
          open_dispatch_count: 0,
          lease_active: 0,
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
  const active = "11111111-1111-4111-8111-111111111111";
  const candidate = "22222222-2222-4222-8222-222222222222";
  const query = async () => ({
    results: [
      {
        phase: "range-closed-uploaded",
        source_sha: "a".repeat(40),
        active_version: active,
        candidate_version: candidate,
        run_id: "123",
        fence_count: 0,
        fence_trigger_count: 0,
        fence_inventory_count: 0,
        open_dispatch_count: 0,
        lease_active: 0,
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
    source_message_matches: false,
    unique_binding_names: false,
    browser_binding_valid: false,
    version_metadata_valid: false,
    active_upload_flags: {
      LARGE_UPLOADS_ENABLED: "missing",
      LARGE_OFFICE_UPLOADS_ENABLED: "missing",
      LARGE_IMAGE_UPLOADS_ENABLED: "missing",
      LARGE_RANGE_UPLOADS_ENABLED: "missing",
    },
    candidate_upload_flags: {
      LARGE_UPLOADS_ENABLED: "missing",
      LARGE_OFFICE_UPLOADS_ENABLED: "missing",
      LARGE_IMAGE_UPLOADS_ENABLED: "missing",
      LARGE_RANGE_UPLOADS_ENABLED: "missing",
    },
    database_binding_valid: false,
    originals_binding_valid: false,
    clean_binding_valid: false,
    assets_binding_valid: false,
    upload_flags_closed: false,
    retained_configuration_matches: false,
  });
});
