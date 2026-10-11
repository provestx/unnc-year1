import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-production-runtime-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/worker.ts")],
  outfile: path.join(temp, "worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "runtime-boundaries",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(virtual:workbench-version|vinext\/server\/(?:app-router-entry|fetch-handler)|cloudflare:workers)$/,
          },
          (args) => ({ path: args.path, namespace: "runtime-mock" }),
        );
        b.onResolve({ filter: /^\.\/(handler|tasks)$/ }, (args) =>
          args.importer === path.join(app, "cloud/worker.ts")
            ? { path: args.path, namespace: "runtime-mock" }
            : null,
        );
        b.onLoad({ filter: /.*/, namespace: "runtime-mock" }, (args) => ({
          contents:
            args.path === "cloudflare:workers"
              ? "export class DurableObject {}"
              : args.path === "virtual:workbench-version"
                ? "export default 'v0.4.1'"
                : args.path.startsWith("vinext/server/")
                  ? "export default {fetch:async()=>new Response('synthetic framework')}"
                  : args.path === "./handler"
                    ? "export const cloudRequest=async()=>null"
                    : "export const taskConnected=env=>Boolean(env.NOTION_TOKEN&&env.NOTION_TASK_SYNC_ENABLED==='true');export const nightlyTasks=async(env,data,time)=>env.onNightly(data,time);",
        }));
      },
    },
  ],
});
const worker = (await import(pathToFileURL(path.join(temp, "worker.mjs"))))
  .default;
after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("production accounts retain the real Worker HTTP to HTTPS redirect", async () => {
  const response = await worker.fetch(
    new Request("http://workbench.invalid/auth/register?returnTo=%2Fhistory"),
    { ACCOUNTS_ENABLED: "true" },
    {},
  );
  assert.equal(response.status, 308);
  assert.equal(
    response.headers.get("Location"),
    "https://workbench.invalid/auth/register?returnTo=%2Fhistory",
  );
  assert.equal(response.headers.get("X-Workbench-Version"), "v0.4.1");
});

test("production accounts preserve the existing scheduled admin task job", async () => {
  const calls = [],
    pending = [],
    data = { tasks: [], marker: "synthetic existing admin snapshot" };
  const env = {
    ACCOUNTS_ENABLED: "true",
    NOTION_TOKEN: "synthetic unused token",
    NOTION_TASK_SYNC_ENABLED: "true",
    DB: {
      prepare(sql) {
        assert.equal(
          sql,
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        );
        return { first: async () => ({ payload: JSON.stringify(data) }) };
      },
    },
    onNightly(value, time) {
      calls.push({ value, time });
    },
  };
  await worker.scheduled({ scheduledTime: 1000 }, env, {
    waitUntil(promise) {
      pending.push(promise);
    },
  });
  await Promise.all(pending);
  assert.deepEqual(calls, [{ value: data, time: 1000 }]);
});

test("isolated local mode still skips all scheduled database and Notion work", async () => {
  const env = {
    ACCOUNTS_ENABLED: "true",
    ACCOUNT_PREVIEW: "isolated-local",
    NOTION_TOKEN: "synthetic unused token",
    NOTION_TASK_SYNC_ENABLED: "true",
    DB: {
      prepare() {
        assert.fail("isolated job read a production snapshot");
      },
    },
    onNightly() {
      assert.fail("isolated job called Notion task work");
    },
  };
  await worker.scheduled({ scheduledTime: 1000 }, env, {
    waitUntil() {
      assert.fail("isolated job started work");
    },
  });
});
