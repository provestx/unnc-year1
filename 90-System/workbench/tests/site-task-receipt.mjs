import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { outputFiles } = await build({
  stdin: {
    contents: 'export {confirmedSiteTask} from "./lib/site-task-save.ts";',
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { confirmedSiteTask } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
test("only explicit review recovery accepts later task state with matching original proof", () => {
  const pageId = "a".repeat(32),
    input = {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId,
      baseVersion: "v1",
      patch: { due: "2026-11-01" },
    };
  const committed = {
    pageId,
    title: "Synthetic",
    completed: false,
    due: "2026-11-01",
    savedAt: "2026-10-17T00:00:00.000Z",
    version: "v2",
  };
  const latest = {
    ...committed,
    due: "2026-11-05",
    completed: true,
    version: "v3",
  };
  const body = {
    saved: true,
    operationId: input.opId,
    task: latest,
    committedTask: committed,
  };
  assert.equal(confirmedSiteTask(200, body, input), null);
  assert.deepEqual(
    confirmedSiteTask(200, body, input, { acceptLaterTask: true }),
    latest,
  );
  assert.equal(
    confirmedSiteTask(
      200,
      { ...body, committedTask: { ...committed, due: "2026-10-01" } },
      input,
      { acceptLaterTask: true },
    ),
    null,
  );
  assert.equal(
    confirmedSiteTask(
      200,
      { ...body, committedTask: { ...committed, pageId: "b".repeat(32) } },
      input,
      { acceptLaterTask: true },
    ),
    null,
  );
});
