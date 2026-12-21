// Bundle TypeScript with the repository's existing esbuild before Node tests.
// No runtime loader, network request or installed browser service is needed.
import { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { textRangePdfWorker } from "../../build/range-pdf-worker-patch.mjs";

export async function largeRangeApi() {
  const app = path.resolve(import.meta.dirname, "../..");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-large-range-api-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const worker = path.join(dir, "pdf.worker.mjs");
  fs.writeFileSync(
    worker,
    textRangePdfWorker(
      fs.readFileSync(
        require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
        "utf8",
      ),
    ),
  );
  const entry = [
    'export * from "./cloud/intake/large-range-browser.ts";',
    'export * from "./cloud/intake/large-range-browser-run.ts";',
    'export * from "./cloud/intake/large-range-image.ts";',
    'export * from "./cloud/intake/large-range-image-browser.ts";',
    'export * from "./cloud/intake/large-range-image-parser.ts";',
    'export * from "./cloud/intake/large-range-office.ts";',
    'export * from "./cloud/intake/large-range-office-parser.ts";',
    'export * from "./cloud/intake/large-range-pdf.ts";',
    'export * from "./cloud/intake/large-upload-storage.ts";',
    'export * from "./cloud/intake/verified-large-range-source.ts";',
    'export * from "./lib/intake/parsing.ts";',
  ].join("\n");
  await build({
    stdin: { contents: entry, resolveDir: app, loader: "ts" },
    outfile: path.join(dir, "api.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "pdfjs-external",
        setup(b) {
          b.onResolve({ filter: /^pdfjs-dist\// }, (args) => ({
            path:
              args.path === "pdfjs-dist/legacy/build/pdf.worker.mjs"
                ? worker
                : require.resolve(args.path),
            external: true,
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(path.join(dir, "api.mjs")));
}
