import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

test("Worker range entry remains closed before all backup writers are enrolled", async (t) => {
  const app = path.resolve(import.meta.dirname, ".."),
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-range-entry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    entryPoints: [path.join(app, "cloud/production-range-entry.ts")],
    outfile: path.join(dir, "entry.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "synthetic-boundaries",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(?:@cloudflare\/playwright|virtual:workbench-range-pdf-assets|cloudflare:workers)$/,
            },
            (args) => ({ path: args.path, namespace: "fixture" }),
          );
          b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents:
              args.path === "@cloudflare/playwright"
                ? 'export async function launch(){throw Error("browser must not launch")}'
                : args.path === "virtual:workbench-range-pdf-assets"
                  ? 'export function builtRangePdfAssets(){throw Error("assets must not load")}'
                  : "export class DurableObject {}",
          }));
        },
      },
    ],
  });
  const entry = await import(pathToFileURL(path.join(dir, "entry.mjs")));
  const env = {
    LARGE_RANGE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: {},
    RANGE_BROWSER: {},
  };
  assert.equal(entry.productionBackupWritersEnrolled(), false);
  await assert.rejects(
    entry.registerInstalledProductionRangeGuard(env, {
      guard: {},
      async admission() {},
    }),
    /enrollment unavailable/,
  );
  await assert.rejects(
    entry.installedProductionRangeInfrastructure(env),
    /enrollment unavailable/,
  );
  assert.equal(
    await entry.installedProductionRangeInfrastructure({}),
    undefined,
  );
});
