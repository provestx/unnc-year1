import assert from "node:assert/strict";
import test from "node:test";
import {
  projectSchedules,
  projectSettings,
  schedulerPreflight,
} from "./diagnose-scheduler-preflight-20261017.mjs";

const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/codex/diagnose-intake-quota-20261017",
  RUNNER_TEMP: "/tmp/local-test-only",
  CLOUDFLARE_API_TOKEN: "local-placeholder-never-real",
};
const root =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/scripts/unncstudy-workbench";
const schedules = {
  schedules: [
    { cron: "30,50 14 * * *", created_on: "PRIVATE_DATE" },
    { cron: "10 15 * * *" },
  ],
};
const settings = {
  bindings: [
    {
      type: "d1",
      name: "DB",
      database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    },
    {
      type: "r2_bucket",
      name: "MATERIAL_ORIGINALS",
      bucket_name: "unncstudy-private-originals",
    },
    {
      type: "r2_bucket",
      name: "MATERIAL_CLEAN",
      bucket_name: "unncstudy-private-clean",
    },
  ],
  usage_model: "standard",
  limits: { cpu_ms: 30000 },
};
const ok = (result) => ({
  status: 200,
  ok: true,
  json: async () => ({ success: true, result }),
});

test("schedule projection reports exact fixed presence without raw expressions", () => {
  assert.deepEqual(projectSchedules(schedules), {
    cronCount: 2,
    matchesEveryMinute: false,
    old1430Present: false,
    old1450Present: false,
    old1510Present: true,
    oldCombined1430And1450Present: true,
  });
  const projected = projectSchedules({
    schedules: [
      { cron: "* * * * *" },
      { cron: "30 14 * * *" },
      { cron: "50 14 * * *" },
      { cron: "PRIVATE_ARBITRARY_EXPRESSION" },
    ],
  });
  assert.equal(projected.matchesEveryMinute, true);
  assert.equal(projected.old1430Present, true);
  assert.equal(projected.old1450Present, true);
  assert.equal(JSON.stringify(projected).includes("PRIVATE_"), false);
  assert.throws(() => projectSchedules([]), /STRUCTURE_INVALID/);
  assert.throws(
    () => projectSchedules({ schedules: [{ cron: 1 }] }),
    /STRUCTURE_INVALID/,
  );
});

test("binding projection never reads variable or secret values", () => {
  const hidden = (type) => {
    const binding = { type };
    for (const key of ["name", "text", "value", "json", "secret_key"])
      Object.defineProperty(binding, key, {
        get() {
          throw new Error("PRIVATE_FIELD_WAS_READ");
        },
      });
    return binding;
  };
  const projected = projectSettings({
    ...settings,
    bindings: [
      ...settings.bindings,
      hidden("plain_text"),
      hidden("secret_text"),
      hidden("PRIVATE_UNKNOWN_BINDING_TYPE"),
    ],
    ignored: "PRIVATE_SETTINGS_BODY",
  });
  assert.equal(projected.bindingCount, 6);
  assert.equal(projected.bindingTypeCounts.d1, 1);
  assert.equal(projected.bindingTypeCounts.r2_bucket, 2);
  assert.equal(projected.bindingTypeCounts.plain_text, 1);
  assert.equal(projected.bindingTypeCounts.secret_text, 1);
  assert.equal(projected.bindingTypeCounts.other, 1);
  assert.equal(projected.expectedDbBindingPresent, true);
  assert.equal(projected.expectedOriginalsBindingPresent, true);
  assert.equal(projected.expectedCleanBindingPresent, true);
  assert.equal(projected.usageModel, "standard");
  assert.equal(projected.limitsCpuMs, 30000);
  const output = JSON.stringify(projected);
  assert.equal(output.includes("PRIVATE_"), false);
  assert.equal(output.includes("9ff1205b"), false);
  assert.equal(output.includes("unncstudy-private"), false);
});

test("missing optional limits stay unknown; resource mismatch is false", () => {
  const absent = projectSettings({ bindings: [] });
  assert.equal(absent.usageModel, "none");
  assert.equal(absent.limitsCpuMs, null);
  assert.equal(absent.expectedDbBindingPresent, false);
  assert.equal(absent.expectedOriginalsBindingPresent, false);
  for (const usage_model of ["bundled", "unbound", "standard"])
    assert.equal(
      projectSettings({ bindings: [], usage_model }).usageModel,
      usage_model,
    );
  assert.equal(
    projectSettings({ bindings: [], usage_model: "PRIVATE_MODEL" }).usageModel,
    "unrecognized",
  );
  const changed = structuredClone(settings);
  changed.bindings[0].database_id = "wrong";
  changed.bindings[1].bucket_name = "wrong";
  assert.equal(projectSettings(changed).expectedDbBindingPresent, false);
  assert.equal(projectSettings(changed).expectedOriginalsBindingPresent, false);
  for (const cpu_ms of [-1, 1.5, "30000", 9007199254740992])
    assert.throws(
      () => projectSettings({ bindings: [], limits: { cpu_ms } }),
      /STRUCTURE_INVALID/,
    );
  assert.throws(() => projectSettings({}), /STRUCTURE_INVALID/);
});

test("only two fixed GETs are made and the report contains no raw data", async () => {
  const calls = [];
  const report = await schedulerPreflight(env, async (url, options) => {
    calls.push(url);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(Object.hasOwn(options, "body"), false);
    return url.endsWith("/schedules") ? ok(schedules) : ok(settings);
  });
  assert.deepEqual(calls, [root + "/schedules", root + "/settings"]);
  assert.equal(report.status, "success");
  assert.equal(report.requestCount, 2);
  assert.equal(report.schedulesHttpStatus, 200);
  assert.equal(report.settingsHttpStatus, 200);
  assert.deepEqual(report.readOnly, { method: "GET", mutationRequests: 0 });
  const output = JSON.stringify(report);
  assert.equal(output.includes(env.CLOUDFLARE_API_TOKEN), false);
  assert.equal(output.includes("PRIVATE_"), false);
});

test("all runner scope guards stop before a network request", async () => {
  for (const key of Object.keys(env)) {
    const report = await schedulerPreflight({ ...env, [key]: "" }, () => {
      assert.fail("scope failure must not fetch");
    });
    assert.equal(report.code, "RUNNER_SCOPE_REQUIRED");
    assert.equal(report.requestCount, 0);
  }
});

test("permission denial stops immediately without reading errors or fallback", async () => {
  for (const deniedIndex of [0, 1])
    for (const status of [401, 403]) {
      let calls = 0;
      const report = await schedulerPreflight(env, async () => {
        if (calls++ === deniedIndex)
          return {
            status,
            ok: false,
            json() {
              assert.fail("permission error body must remain unread");
            },
          };
        return ok(schedules);
      });
      assert.equal(report.status, "failed");
      assert.equal(report.code, "PERMISSION_DENIED");
      assert.equal(calls, deniedIndex + 1);
      assert.equal(report.requestCount, deniedIndex + 1);
    }
});

test("HTTP, JSON, API, structure, and transport failures reveal fixed codes only", async () => {
  const cases = [
    [{ status: 500, ok: false }, "HTTP_ERROR"],
    [
      {
        status: 200,
        ok: true,
        json: async () => {
          throw new Error("PRIVATE_JSON");
        },
      },
      "RESPONSE_INVALID",
    ],
    [
      {
        status: 200,
        ok: true,
        json: async () => ({ success: false, errors: ["PRIVATE_API"] }),
      },
      "API_RESPONSE_REJECTED",
    ],
    [ok({ arbitrary: "PRIVATE_BODY" }), "STRUCTURE_INVALID"],
  ];
  for (const [response, code] of cases) {
    let calls = 0;
    const report = await schedulerPreflight(env, async () => {
      calls++;
      return response;
    });
    assert.equal(report.code, code);
    assert.equal(calls, 1);
    assert.equal(JSON.stringify(report).includes("PRIVATE_"), false);
  }
  const report = await schedulerPreflight(env, async () => {
    throw new Error("PRIVATE_NETWORK");
  });
  assert.equal(report.code, "REQUEST_UNAVAILABLE");
  assert.equal(report.requestCount, 1);
  assert.equal(JSON.stringify(report).includes("PRIVATE_"), false);
});
