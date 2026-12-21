import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_PAGES,
  PUBLIC_PAGES,
  isAppPage,
  isPublicPage,
  isPublicStaticAsset,
} from "../lib/app-routes.mjs";

test("public hub routes and authenticated app routes are strictly disjoint", () => {
  for (const pub of PUBLIC_PAGES) {
    assert.equal(isPublicPage(pub), true);
    assert.equal(isAppPage(pub), false);
  }
  for (const priv of APP_PAGES) {
    assert.equal(isPublicPage(priv), false);
    assert.equal(isAppPage(priv), true);
  }
  assert.equal(isPublicPage("/hub/grade-calculator"), true);
  assert.equal(isPublicPage("/hub/campus-links"), true);
  assert.equal(isAppPage("/hub/grade-calculator"), false);
});

test("public route matcher rejects traversal, uppercase, nested paths, and API paths", () => {
  for (const bad of [
    "/hub/",
    "/hub/../admin",
    "/hub/a/b",
    "/hub/Admin",
    "/api/local/data",
    "/api/local/v2/me",
    "/admin",
    "/today",
  ]) {
    assert.equal(isPublicPage(bad), false, bad);
  }
});

test("public static asset matcher allows only build chunks and listed static files", () => {
  assert.equal(
    isPublicStaticAsset("/_next/static/chunks/hub-A1b2C3d4.js"),
    true,
  );
  assert.equal(isPublicStaticAsset("/_next/static/css/hub-A1b2C3d4.css"), true);
  assert.equal(isPublicStaticAsset("/favicon.svg"), true);
  assert.equal(isPublicStaticAsset("/api/local/data"), false);
  assert.equal(isPublicStaticAsset("/_next/static/secret.json"), false);
});
