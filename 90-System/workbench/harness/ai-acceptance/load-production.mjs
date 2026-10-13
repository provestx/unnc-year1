// Same offline bundling approach used by tests/stage2-intake-ai.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
export const app = path.resolve(import.meta.dirname, "../..");
export const productionEntries = {
  validation: "lib/intake/validation.ts",
  parsing: "lib/intake/parsing.ts",
  cleaning: "lib/materials/cleaning.ts",
  materials: "cloud/materials/service.ts",
  primitives: "lib/intake/primitives.ts",
  deepseek: "cloud/intake/deepseek.ts",
};
export async function loadProduction() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-ai-acceptance-"));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
  try {
    const modules = {};
    const files = new Set();
    for (const [name, entry] of Object.entries(productionEntries)) {
      const built = await build({ entryPoints: [path.join(app, entry)], outfile: path.join(temp, name + ".mjs"), bundle: true, platform: "node", format: "esm", metafile: true, absWorkingDir: app, external: ["pdfjs-dist/legacy/build/pdf.mjs"], logLevel: "silent" });
      for (const file of Object.keys(built.metafile.inputs)) if (!file.startsWith("node_modules/")) files.add(file);
      modules[name] = await import(pathToFileURL(path.join(temp, name + ".mjs")));
    }
    modules.pdfjs = await import(pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")));
    return { modules, files: [...files].sort(), cleanup: () => fs.rmSync(temp, { recursive: true, force: true }) };
  } catch (error) { fs.rmSync(temp, { recursive: true, force: true }); throw error; }
}
