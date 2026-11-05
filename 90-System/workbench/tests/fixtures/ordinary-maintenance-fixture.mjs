// Actual isolated D1/auth/maintenance assembly shared by focused Node/browser tests.
import assert from "node:assert/strict";
import fs from "node:fs";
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
  const emailSql = fs
    .readFileSync(
      new URL(
        "../../cloud/migrations/0016-email-verification.sql",
        import.meta.url,
      ),
      "utf8",
    )
    .replace(/^\s*--.*$/gm, "");
  const [emailTables, ...emailTriggers] = emailSql.split(/(?=CREATE TRIGGER )/);
  for (const statement of emailTables
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await f.run(statement);
  for (const trigger of emailTriggers) await f.run(trigger.trim());
  for (const statement of fs
    .readFileSync(
      new URL(
        "../../cloud/migrations/0019-registration-email-verification.sql",
        import.meta.url,
      ),
      "utf8",
    )
    .replace(/^\s*--.*$/gm, "")
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await f.run(statement);
  const mail = [];
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    SESSION_SECRET: "synthetic-session-only",
    LOGIN_PASSWORD_HASH: await api.digest("synthetic-admin-only"),
    REGISTRATION_PASSWORD_HASH: await api.digest("synthetic-registration"),
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "unit-test-only-maintenance-fixture-secret",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        mail.push(message);
      },
    },
  });
  const passwordHash = await api.hashPassword("synthetic-account-only");
  await f.run(
    "UPDATE auth_users SET password_hash=? WHERE id IN (?,?)",
    passwordHash,
    ALICE,
    OWNER,
  );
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
    return api.withSiteMaintenanceRequest(
      req,
      f.env,
      api.sessionRole,
      () => api.cloudRequest(req, f.env),
      options.runtime,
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
  let formSequence = 0;
  const form = async (path, fields) => {
    let page = await call(path);
    assert.equal(page.status, 200);
    let html = await page.text();
    if (path === "/auth/register") {
      const email = `maintenance${++formSequence}@nottingham.edu.cn`;
      const submit = async (previous, previousHtml, values) =>
        call("/auth/registration-verification", {
          method: "POST",
          cookie: previous.headers.get("Set-Cookie").split(";")[0],
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            ...values,
            csrfToken: previousHtml.match(
              /name="csrfToken" value="([a-f0-9]+)"/,
            )[1],
          }).toString(),
        });
      page = await submit(page, html, { action: "issue", email });
      html = await page.text();
      const code = mail
        .findLast((message) => message.to === email)
        ?.text.match(/\b\d{6}\b/)?.[0];
      assert.ok(code, "isolated verification code was captured");
      page = await submit(page, html, { action: "verify", email, code });
      html = await page.text();
      const proof = html.match(
        /name="ordinaryProof" value="([a-f0-9]{64})"/,
      )?.[1];
      assert.ok(proof, "registration proof was issued");
      fields = { ...fields, studentEmail: email, ordinaryProof: proof };
    }
    const csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)[1];
    return {
      html,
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
    mail,
    call,
    request,
    intercept,
    form,
    setMaintenance,
  };
}
