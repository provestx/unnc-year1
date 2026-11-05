// Build disposable fixed-synthetic probe inputs. No credential, deployment,
// service call, remote resource or user material is read or created here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { accountId } from "./release-backup.mjs";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
export async function prepareRangeBrowserProbe() {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-synthetic-range-probe-"),
  );
  try {
    const files = [
      "pdfjs-dist/legacy/build/pdf.mjs",
      "pdfjs-dist/legacy/build/pdf.worker.mjs",
    ].map((name) => fs.readFileSync(require.resolve(name)));
    if (
      files.some((file) => !file.length) ||
      files.reduce((n, file) => n + file.length, 0) > 4 * 1024 * 1024
    )
      throw new Error("Probe PDF assets exceed bound");
    const encoded = files.map((file) => file.toString("base64")),
      hashes = files.map((file) =>
        createHash("sha256").update(file).digest("hex"),
      );
    await build({
      entryPoints: [
        path.join(app, "tests/fixtures/browser-run-probe/range-worker.ts"),
      ],
      outfile: path.join(directory, "worker.mjs"),
      bundle: true,
      platform: "neutral",
      format: "esm",
      external: ["cloudflare:workers", "node:*", "@cloudflare/playwright"],
      plugins: [
        {
          name: "synthetic-pdf-assets",
          setup(builder) {
            builder.onResolve(
              { filter: /^virtual:workbench-range-pdf-assets$/ },
              () => ({ path: "pdf-assets", namespace: "probe" }),
            );
            builder.onLoad({ filter: /.*/, namespace: "probe" }, () => ({
              contents: `const d=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));export function builtRangePdfAssets(){return {pdfModule:d(${JSON.stringify(encoded[0])}),pdfWorker:d(${JSON.stringify(encoded[1])}),pdfModuleSha256:${JSON.stringify(hashes[0])},pdfWorkerSha256:${JSON.stringify(hashes[1])}}}`,
              loader: "js",
            }));
          },
        },
      ],
    });
    // Wrangler resolves the existing locally installed package, never credentials.
    fs.symlinkSync(
      path.join(app, "node_modules"),
      path.join(directory, "node_modules"),
      "dir",
    );
    fs.writeFileSync(
      path.join(directory, "wrangler.json"),
      JSON.stringify(
        {
          name: "unnc-isolated-browser-run-probe",
          account_id: accountId,
          main: "worker.mjs",
          compatibility_date: "2026-05-15",
          compatibility_flags: ["nodejs_compat"],
          browser: { binding: "SYNTHETIC_BROWSER", remote: true },
          vars: { PROBE_NONCE: randomBytes(32).toString("hex") },
          workers_dev: false,
          preview_urls: false,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    return {
      directory,
      paths: ["/pdf", "/docx", "/pptx", "/image"],
      pdfAssetSha256: hashes,
    };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await prepareRangeBrowserProbe()));
