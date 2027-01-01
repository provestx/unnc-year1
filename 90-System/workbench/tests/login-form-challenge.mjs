// Real auth guard and disposable D1; synthetic credentials, no production reads.
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures/ordinary-maintenance-fixture.mjs";
import { ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { hashPassword } from "../cloud/account-crypto.mjs";

async function currentEmailFixture(t) {
  const f = await fixture(t);
  await f.run(
    "UPDATE auth_users SET password_hash=? WHERE id=?",
    await hashPassword("synthetic-admin-only"),
    ALICE,
  );
  return f;
}

test("expired, overwritten and consumed challenges remain 403 with an explicit renewal marker", async (t) => {
  const f = await currentEmailFixture(t);
  await f.setMaintenance(false);
  for (const variant of ["expired", "overwritten", "consumed"]) {
    const form = await f.form("/auth/login", {
      loginEmail: "alice_demo@example.invalid",
      password: "synthetic-admin-only",
    });
    if (variant === "expired")
      await f.run("UPDATE auth_form_tokens SET expires_at=0");
    if (variant === "overwritten")
      form.cookie = (await f.form("/auth/login", {})).cookie;
    if (variant === "consumed")
      assert.equal((await f.call("/auth/login", form)).status, 303);
    const before = await f.DB.prepare(
      "SELECT count(*) n FROM auth_sessions",
    ).first("n");
    const response = await f.call("/auth/login", form);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("X-Workbench-Form-Expired"), "1");
    assert.match(await response.text(), /页面已过期/);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    assert.equal(
      await f.DB.prepare("SELECT count(*) n FROM auth_sessions").first("n"),
      before,
    );
  }
});

test("cross-origin, malformed forms and wrong credentials never claim a renewable challenge rejection", async (t) => {
  const f = await currentEmailFixture(t);
  await f.setMaintenance(false);
  for (const variant of ["cross-origin", "duplicate", "password"]) {
    const form = await f.form("/auth/login", {
      loginEmail: "alice_demo@example.invalid",
      password:
        variant === "password"
          ? "synthetic-wrong-only"
          : "synthetic-admin-only",
    });
    if (variant === "cross-origin")
      form.headers.Origin = "https://attacker.invalid";
    if (variant === "duplicate") form.body += "&csrfToken=duplicate";
    const before = await f.DB.prepare(
      "SELECT count(*) n FROM auth_sessions",
    ).first("n");
    const response = await f.call("/auth/login", form);
    assert.equal(
      response.status,
      variant === "cross-origin" ? 403 : variant === "duplicate" ? 400 : 401,
    );
    assert.equal(response.headers.get("X-Workbench-Form-Expired"), null);
    assert.equal(
      await f.DB.prepare("SELECT count(*) n FROM auth_sessions").first("n"),
      before,
    );
  }
});

test("native login charges only consumed challenges and consumes even on rate limit", async (t) => {
  const f = await currentEmailFixture(t);
  await f.setMaintenance(false);
  const loginEmail = "alice_demo@example.invalid";
  const key = await f.api.tokenHash("login:" + loginEmail);
  const attempts = () =>
    f.DB.prepare("SELECT attempts FROM auth_rate_limits WHERE id=?")
      .bind(key)
      .first("attempts");
  const issue = () =>
    f.form("/auth/login", { loginEmail, password: "synthetic-wrong-only" });
  const form = await issue();
  assert.equal((await f.call("/auth/login", form)).status, 401);
  assert.equal(await attempts(), 1);
  assert.equal((await f.call("/auth/login", form)).status, 403);
  assert.equal(await attempts(), 1);
  await f.run("UPDATE auth_rate_limits SET attempts=50 WHERE id=?", key);
  const limited = await issue();
  assert.equal((await f.call("/auth/login", limited)).status, 429);
  assert.equal((await f.call("/auth/login", limited)).status, 403);
  assert.equal(await attempts(), 50);
});
