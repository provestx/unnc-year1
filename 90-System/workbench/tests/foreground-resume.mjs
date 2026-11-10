import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const source = fs.readFileSync(
  path.join(app, "lib/foreground-resume.ts"),
  "utf8",
);

test("the shared resume bus never reloads or remounts the document", () => {
  assert.doesNotMatch(source, /location\.reload|router\.refresh|history\.go/);
  assert.match(source, /addEventListener\("visibilitychange"/);
  assert.match(source, /addEventListener\("focus"/);
  assert.match(source, /addEventListener\("pageshow"/);
});

test("drafts and scroll restore are account-scoped sessionStorage, and empty writes clear", async (t) => {
  const compiled = await build({
    entryPoints: [path.join(app, "lib/foreground-resume.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
  });
  const store = new Map();
  const fake = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
  const previousStorage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: fake,
  });
  t.after(() => {
    if (previousStorage === undefined) delete globalThis.sessionStorage;
    else
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: previousStorage,
      });
  });
  const api = await import(
    "data:text/javascript;base64," +
      Buffer.from(compiled.outputFiles[0].contents).toString("base64")
  );
  api.writeForegroundDraft("acct", "practice", "recall-draft:s1", {
    text: "未提交作答",
  });
  assert.deepEqual(
    api.readForegroundDraft("acct", "practice", "recall-draft:s1"),
    { text: "未提交作答" },
  );
  assert.equal(
    api.readForegroundDraft("other", "practice", "recall-draft:s1"),
    null,
  );
  api.clearForegroundDraft("acct", "practice", "recall-draft:s1");
  assert.equal(
    api.readForegroundDraft("acct", "practice", "recall-draft:s1"),
    null,
  );
  api.rememberForegroundScroll("acct", "/practice", 480);
  assert.equal(api.restoreForegroundScroll("acct", "/practice"), 480);
  assert.equal(api.restoreForegroundScroll("acct", "/today"), null);
  assert.deepEqual(api.retainedDraftStorage("recall-draft:s1"), {
    page: "practice",
    field: "recall-draft:s1",
  });
  assert.deepEqual(api.retainedDraftStorage("understanding:draft:m1"), {
    page: "understanding",
    field: "understanding:draft:m1",
  });
  assert.equal(api.retainedDraftStorage("learning:history"), null);
});
