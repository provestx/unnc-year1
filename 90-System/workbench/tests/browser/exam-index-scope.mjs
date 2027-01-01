// Exercise the actual storage module in two same-origin tabs without a server.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
import test from "node:test";
const built = await build({
  entryPoints: ["lib/session-index.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "indexCache",
});
test("exam index rejects late decrypts and stale writers, scoped by grant and session", async (t) => {
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  });
  t.after(() => b.close());
  const ctx = await b.newContext();
  await ctx.route("**/*", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<!doctype html><main></main>",
    }),
  );
  const open = async () => {
    const p = await ctx.newPage();
    await p.goto("https://exam.invalid");
    await p.addScriptTag({ content: built.outputFiles[0].text });
    return p;
  };
  const activate = (page, grant = "first", session = "session") =>
    page.evaluate(
      async ([grant, session]) => {
        indexCache.activateSessionIndex("owner", grant, session);
        window.view = indexCache.sessionIndex("owner", grant, session);
        return view.read();
      },
      [grant, session],
    );
  const invalidate = (p) =>
    p.evaluate(async () => {
      dispatchEvent(
        new CustomEvent("workbench-private-write", {
          detail: { accountId: "owner", prefixes: ["materials:"] },
        }),
      );
      return view.read();
    });
  const a = await open(),
    bTab = await open();
  await activate(a);
  await activate(bTab);
  await invalidate(a);
  await a.evaluate(() => view.save("first"));
  assert.equal(await a.evaluate(() => view.read()), "first");
  assert.equal(await invalidate(bTab), undefined);
  await a.evaluate(() => view.save("late"));
  assert.equal(await activate(a), undefined);
  await bTab.evaluate(() => view.save("before-decrypt"));
  await a.evaluate(async () => {
    const decrypt = SubtleCrypto.prototype.decrypt;
    let started, release;
    const signal = new Promise((r) => (started = r));
    const gate = new Promise((r) => (release = r));
    SubtleCrypto.prototype.decrypt = async function (...args) {
      started();
      await gate;
      return decrypt.apply(this, args);
    };
    window.pending = view.read();
    window.release = release;
    await Promise.race([
      signal,
      pending.then(() => {
        throw Error("Expected encrypted data");
      }),
    ]);
  });
  await invalidate(bTab);
  assert.equal(
    await a.evaluate(() => {
      release();
      return pending;
    }),
    undefined,
  );
  await bTab.evaluate(() => view.save("first grant"));
  assert.equal(await activate(a, "second"), undefined);
  await a.evaluate(() => view.save("second grant"));
  assert.equal(await activate(bTab, "second", "new-session"), undefined);
  await bTab.evaluate(() => view.save("temporary"));
  assert.equal(
    await bTab.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 31 * 60000;
      return view.read();
    }),
    undefined,
  );
  const blocked = await open();
  await blocked.evaluate(() =>
    Object.defineProperty(window, "indexedDB", {
      get() {
        throw Error("disabled");
      },
    }),
  );
  assert.equal(await activate(blocked), undefined);
  await blocked.evaluate(() => view.save("unavailable"));
});
