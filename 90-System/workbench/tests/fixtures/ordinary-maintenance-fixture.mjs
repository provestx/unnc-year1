// Actual isolated D1/auth/maintenance assembly shared by focused Node/browser tests.
import assert from "node:assert/strict";
import { stage2Api } from "./stage2-api.mjs";
import { runtimeFixture, ALICE, OWNER } from "./stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
export const origin = "https://workbench.invalid";
export const maintained = {
  enabled: true,
  message: "Synthetic maintenance",
  estimatedRestoreAt: "稍后",
  retryAfter: 23,
};
export async function fixture(
  t,
  { native = true, requestOrigin = origin } = {},
) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-assembly.ts";export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/access/site-writes.ts";export {sessionRole,sessionToken,digest} from "./cloud/handler.ts";export {saveSiteTask} from "./cloud/site-tasks.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    ownerPreview: true,
    origin: requestOrigin,
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      await f.run(statement);
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    SESSION_SECRET: "synthetic-session-only",
    LOGIN_PASSWORD_HASH: await api.digest("synthetic-admin-only"),
    REGISTRATION_PASSWORD_HASH: await api.digest("synthetic-registration"),
  });
  api.bindSiteMaintenance(f.DB);
  if (native) {
    const bucket = {
      async get() {
        assert.fail("No source object read in account-write tests");
      },
      async put() {
        assert.fail("No object upload in account-write tests");
      },
    };
    Object.assign(f.env, {
      STAGE2_ACCESS_ENABLED: "true",
      MATERIAL_ORIGINALS: bucket,
      MATERIAL_CLEAN: { ...bucket },
    });
    await api.ensureConfiguredProductionRuntime(f.env);
    // New configured 1.1 does not install the older reviewed-release wrapper.
    assert.equal(api.hasReleaseMaintenance(f.DB), false);
  }
  const data = { ...api.emptyAccountData(), fileAssets: {}, previewAssets: {} };
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='personal'",
    JSON.stringify(data),
  );
  for (const id of [ALICE, OWNER])
    await f.run(
      "INSERT INTO user_workbench_snapshots VALUES(?,?)",
      id,
      JSON.stringify(data),
    );
  const setMaintenance = (enabled) =>
    f.run(
      "INSERT INTO task_sync_state VALUES('site:maintenance',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      JSON.stringify({ ...maintained, enabled }),
    );
  const request = (
    path,
    { actor, cookie, method = "GET", body, headers } = {},
  ) =>
    new Request(requestOrigin + path, {
      method,
      headers: {
        Cookie:
          cookie ?? (actor ? "__Host-workbench=" + f.tokens.get(actor) : ""),
        Origin: requestOrigin,
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  const call = async (path, options = {}) => {
    const req = request(path, options);
    return api.withSiteMaintenanceRequest(req, f.env, api.sessionRole, () =>
      api.cloudRequest(req, f.env),
    );
  };
  const batch = f.DB.batch.bind(f.DB);
  let beforeBatch;
  f.DB.batch = async (statements) => {
    const hook = beforeBatch;
    beforeBatch = undefined;
    await hook?.();
    return batch(statements);
  };
  const intercept = (hook) => {
    beforeBatch = hook;
  };
  const form = async (path, fields) => {
    const page = await call(path);
    assert.equal(page.status, 200);
    const html = await page.text();
    const csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)[1];
    return {
      method: "POST",
      cookie: page.headers.get("Set-Cookie").split(";")[0],
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, csrfToken: csrf }).toString(),
    };
  };
  return {
    ...f,
    api,
    data,
    call,
    request,
    intercept,
    form,
    setMaintenance,
  };
}
