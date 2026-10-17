// Direct HTTP against the compiled local Worker, native auth and disposable D1.
// No browser navigation, production access, uploads or model calls.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startNativeFixture } from "./browser/native-fixture.mjs";
import { APP_PAGES, isAppPage } from "../lib/app-routes.mjs";

test("processing deep link serves the native app shell for GET/HEAD and preserves auth boundaries", async () => {
  assert.ok(APP_PAGES.includes("/processing"));
  assert.equal(isAppPage("/processing/private"), false);
  const fixture = await startNativeFixture();
  let failed = true;
  const request = (path, options = {}) =>
    fetch(fixture.url + path, { redirect: "manual", ...options });
  try {
    const d1 = path.join(fixture.temp, "state/v3/d1");
    const databases = fs
      .readdirSync(d1, { recursive: true })
      .filter((file) => file.endsWith(".sqlite"))
      .filter((file) => {
        const candidate = new DatabaseSync(path.join(d1, file), {
          readOnly: true,
        });
        try {
          return (
            candidate
              .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='platform_owner'",
              )
              .get() !== undefined
          );
        } finally {
          candidate.close();
        }
      });
    assert.equal(databases.length, 1);
    const sql = new DatabaseSync(path.join(d1, databases[0]));
    try {
      sql
        .prepare(
          "INSERT INTO platform_owner VALUES(1,?,'synthetic-http-owner')",
        )
        .run(fixture.users.native_bob.id);
    } finally {
      sql.close();
    }
    for (const method of ["GET", "HEAD"]) {
      const anonymous = await request("/processing", { method });
      assert.equal(anonymous.status, 303);
      assert.equal(
        new URL(anonymous.headers.get("location"), fixture.url).pathname,
        "/auth/login",
      );
    }
    for (const [username, user] of Object.entries(fixture.users)) {
      const loginPage = await request("/auth/login");
      const csrfToken = (await loginPage.text()).match(
        /name="csrfToken" value="([a-f0-9]+)"/,
      )[1];
      const login = await request("/auth/login", {
        method: "POST",
        headers: {
          Cookie: loginPage.headers.get("set-cookie").split(";")[0],
          Origin: fixture.url,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          username,
          password: user.password,
          csrfToken,
        }),
      });
      assert.equal(login.status, 303);
      const headers = {
        Cookie: login.headers.get("set-cookie").split(";")[0],
      };
      const identity = await (await request("/auth/me", { headers })).json();
      assert.equal(identity.account.id, user.id);
      const principal = await (
        await request("/api/local/v2/me", { headers })
      ).json();
      assert.equal(
        principal.role,
        username === "native_bob" ? "platform_owner" : "user",
      );
      for (const method of ["GET", "HEAD"]) {
        const response = await request("/processing", { method, headers });
        assert.equal(response.status, 200, username + " " + method);
        assert.match(response.headers.get("content-type"), /text\/html/);
        assert.match(
          response.headers.get("cache-control"),
          /private.*no-store/,
        );
        const body = await response.text();
        if (method === "HEAD") assert.equal(body, "");
        else assert.match(body, /<!DOCTYPE html>|<!doctype html>/);
      }
      for (const [path, status] of [
        ["/processing/private", 403],
        ["/api/local/v2/admin/not-a-feature", 404],
        ["/api/local/sync", 403],
      ])
        assert.equal((await request(path, { headers })).status, status, path);
      assert.equal(
        (await request("/api/local/v2/admin/maintenance", { headers })).status,
        username === "native_bob" ? 200 : 403,
      );
      assert.equal(
        (await request("/processing", { method: "POST", headers })).status,
        403,
      );
    }
    failed = false;
  } finally {
    await fixture.close({ failed });
  }
});
