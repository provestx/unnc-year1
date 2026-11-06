import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readLargeReleaseState } from "../scripts/read-large-release-state.mjs";

test("reads only fixed release metadata and does not expose other fields", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const query = async (sql) => {
    assert.match(sql, /^SELECT\s/);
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
  const result = await readLargeReleaseState({
    query,
    read,
    readDetails: async () => null,
  });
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

test("reads acceptance operation state without exposing rows or identifiers", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  let count = 0;
  const query = async (sql, params = []) => {
    assert.match(sql, /^SELECT\s/);
    if (++count === 1)
      return {
        results: [
          {
            phase: "cutover-fence-confirmed",
            source_sha: "a".repeat(40),
            active_version: id,
            candidate_version: id,
            run_id: "123",
            activation_run_id: "456",
            activation_version: id,
            fence_count: 1,
            fence_trigger_count: 4,
            fence_inventory_count: 22,
            open_dispatch_count: 22,
            lease_active: 0,
          },
        ],
      };
    assert.equal(params[0], "range-candidate:run:456");
    return {
      results: [
        {
          run_count: 1,
          run_state: "active",
          receipt_count: 0,
          proof_count: 0,
          upload_count: 1,
          upload_state: "uploading",
          completed_parts: 3,
          pending_part: null,
          secret: "not-output",
        },
      ],
    };
  };
  const read = async () => ({
    deployments: [{ versions: [{ version_id: id, percentage: 100 }] }],
  });
  const result = await readLargeReleaseState({
    query,
    read,
    readDetails: async () => null,
  });
  assert.deepEqual(result.acceptance, {
    run_count: 1,
    run_state: "active",
    receipt_count: 0,
    proof_count: 0,
    upload_count: 1,
    upload_state: "uploading",
    completed_parts: 3,
    pending_part: null,
  });
  assert.equal(JSON.stringify(result).includes("not-output"), false);
});
test("acceptance metadata query reads the real operation without revealing its contents", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY, payload TEXT); CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE ai_daily_usage(state TEXT); CREATE TABLE study_writer_lease(id TEXT,expires_at INTEGER); CREATE TABLE material_large_upload_operations(owner_id TEXT,operation_id TEXT,state TEXT,payload TEXT)",
    );
    const id = "11111111-1111-4111-8111-111111111111";
    const checkpoint = {
      phase: "cutover-fence-confirmed",
      sourceSha: "a".repeat(40),
      activeVersionId: id,
      candidateVersionId: id,
      runId: "123",
      activationRunId: "456",
      activationVersionId: id,
    };
    const insert = db.prepare("INSERT INTO task_sync_state VALUES(?,?)");
    insert.run(
      "release:large-container-provision:v1",
      JSON.stringify(checkpoint),
    );
    insert.run(
      "range-candidate:run:456",
      JSON.stringify({
        state: "active",
        accountId: "owner",
        operationId: "operation",
      }),
    );
    db.prepare(
      "INSERT INTO material_large_upload_operations VALUES(?,?,?,?)",
    ).run(
      "owner",
      "operation",
      "uploading",
      JSON.stringify({
        parts: [{ etag: "private" }, { etag: "private" }],
        pending: { partNumber: 3 },
      }),
    );
    const query = async (sql, params = []) => ({
      results: db.prepare(sql).all(...params),
    });
    const read = async () => ({
      deployments: [{ versions: [{ version_id: id, percentage: 100 }] }],
    });
    const result = await readLargeReleaseState({
      query,
      read,
      readDetails: async () => null,
    });
    assert.equal(result.acceptance.upload_state, "uploading");
    assert.equal(result.acceptance.completed_parts, 2);
    assert.equal(result.acceptance.pending_part, 3);
    assert.equal(result.acceptance.receipt_count, 0);
    assert.doesNotMatch(JSON.stringify(result), /owner|operation|private/);
    db.prepare("UPDATE material_large_upload_operations SET payload=?").run(
      "{invalid",
    );
    await assert.rejects(
      readLargeReleaseState({ query, read, readDetails: async () => null }),
      /Acceptance state invalid/,
    );
    db.prepare("UPDATE material_large_upload_operations SET payload=?").run(
      JSON.stringify({ parts: [], pending: { partNumber: 21 } }),
    );
    await assert.rejects(
      readLargeReleaseState({ query, read, readDetails: async () => null }),
      /Acceptance state invalid/,
    );
    db.prepare("DELETE FROM material_large_upload_operations").run();
    const absent = await readLargeReleaseState({
      query,
      read,
      readDetails: async () => null,
    });
    assert.equal(absent.acceptance.completed_parts, null);
    assert.equal(absent.acceptance.pending_part, null);
  } finally {
    db.close();
  }
});
