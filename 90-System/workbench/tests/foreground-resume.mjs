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
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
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
  api.writeForegroundDraft("acct", "practice", "recall-draft:s1", {
    text: "未提交作答",
  });
  api.rememberForegroundScroll("acct", "/practice", 480);
  api.writeForegroundDraft("other", "practice", "recall-draft:s1", {
    text: "另一账号",
  });
  api.clearForegroundSessionMemory("acct");
  assert.equal(
    api.readForegroundDraft("acct", "practice", "recall-draft:s1"),
    null,
  );
  assert.equal(api.restoreForegroundScroll("acct", "/practice"), null);
  assert.deepEqual(
    api.readForegroundDraft("other", "practice", "recall-draft:s1"),
    { text: "另一账号" },
  );
  api.clearForegroundSessionMemory();
  assert.equal(
    api.readForegroundDraft("other", "practice", "recall-draft:s1"),
    null,
  );
});

test("recall draft restore never overlays a later submitted answer", async () => {
  const compiled = await build({
    entryPoints: [path.join(app, "lib/learning/autosave.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
  });
  const api = await import(
    "data:text/javascript;base64," +
      Buffer.from(compiled.outputFiles[0].contents).toString("base64")
  );
  const saved = new Map([
    ["q1", { kind: "text", text: "已提交", condition: "independent" }],
  ]);
  const stale = {
    revision: "1",
    drafts: { q1: "旧草稿" },
    kinds: { q1: "text" },
    conditions: { q1: "unknown" },
    ids: ["q1"],
  };
  assert.equal(api.shouldRestoreRecallDraft(stale, "q1", "2", saved), false);
  const sameRevision = { ...stale, revision: "2" };
  assert.equal(
    api.shouldRestoreRecallDraft(sameRevision, "q1", "2", saved),
    true,
  );
  const matching = {
    ...sameRevision,
    drafts: { q1: "已提交" },
    conditions: { q1: "independent" },
  };
  assert.equal(api.shouldRestoreRecallDraft(matching, "q1", "2", saved), false);
  assert.equal(api.shouldRestoreRecallDraft(stale, "q1", "2", new Map()), true);
});
