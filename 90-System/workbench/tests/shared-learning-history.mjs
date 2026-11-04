import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-history-shared-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/learning/shared-history.ts")],
  outfile: path.join(temp, "shared.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "controlled-history",
      setup(b) {
        b.onResolve({ filter: /^\.\/client$/ }, () => ({
          path: "client",
          namespace: "controlled",
        }));
        b.onLoad({ filter: /.*/, namespace: "controlled" }, () => ({
          contents:
            "export function createLearningClient(options) { return { history: () => globalThis.__sharedHistoryFixture(options) }; }",
        }));
      },
    },
  ],
});
const { readSharedLearningHistory } = await import(
  pathToFileURL(path.join(temp, "shared.mjs"))
);

test("coalesces only concurrent same-session reads and preserves cancellation isolation", async () => {
  const calls = [];
  globalThis.__sharedHistoryFixture = (options) =>
    new Promise((resolve, reject) => {
      calls.push({ ...options, resolve });
      options.signal.addEventListener(
        "abort",
        () => reject(new Error("underlying aborted")),
        { once: true },
      );
    });
  try {
    const a = new AbortController(),
      b = new AbortController(),
      c = new AbortController();
    const one = readSharedLearningHistory({
      accountId: "account-a",
      csrfToken: "session-a",
      signal: a.signal,
    });
    const two = readSharedLearningHistory({
      accountId: "account-a",
      csrfToken: "session-a",
      signal: b.signal,
    });
    const other = readSharedLearningHistory({
      accountId: "account-b",
      csrfToken: "session-b",
      signal: c.signal,
    });
    assert.equal(calls.length, 2);
    a.abort();
    await assert.rejects(one, /aborted/);
    assert.equal(calls[0].signal.aborted, false);
    calls[0].resolve([{ sessionId: "first" }]);
    calls[1].resolve([{ sessionId: "other" }]);
    assert.deepEqual(await two, [{ sessionId: "first" }]);
    assert.deepEqual(await other, [{ sessionId: "other" }]);
    const later = new AbortController();
    const fresh = readSharedLearningHistory({
      accountId: "account-a",
      csrfToken: "session-a",
      signal: later.signal,
    });
    assert.equal(calls.length, 3, "completed results must not be retained");
    later.abort();
    await assert.rejects(fresh, /aborted/);
    assert.equal(calls[2].signal.aborted, true);
  } finally {
    delete globalThis.__sharedHistoryFixture;
  }
});
