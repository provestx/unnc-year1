import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { rangePdfAssetsPlugin } from "../build/range-pdf-assets-plugin.mjs";
import { pathToFileURL } from "node:url";

test("Worker range entry initializes once with real build assets and existing bindings", async (t) => {
  const app = path.resolve(import.meta.dirname, ".."),
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-range-entry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const assets = rangePdfAssetsPlugin();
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
                  ? assets.load(assets.resolveId(args.path))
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
  const [first, second] = await Promise.all([
    entry.installedProductionRangeInfrastructure(env),
    entry.installedProductionRangeInfrastructure(env),
  ]);
  assert.equal(first, second);
  assert.equal(first.bucket, env.MATERIAL_ORIGINALS);
  assert.equal(typeof first.pdfRenderer.render, "function");
  assert.equal(typeof first.pdfRenderer.readText, "function");
  env.RANGE_BROWSER = {};
  await assert.rejects(
    entry.installedProductionRangeInfrastructure(env),
    /infrastructure changed/,
  );
  await assert.rejects(
    entry.installedProductionRangeInfrastructure({
      LARGE_RANGE_UPLOADS_ENABLED: "true",
    }),
    /infrastructure unavailable/,
  );
  assert.equal(
    await entry.installedProductionRangeInfrastructure({}),
    undefined,
  );
});
